#!/usr/bin/env node
/**
 * LiveMotion Batch CLI — Built-in OpenAPI client for automated custom-motion Live Photo (.pvt / JPG+MOV) generation
 * Supports: me, capabilities, generate (--dry-run), status <batch_id|request_id>, download <batch_id|request_id>
 */
import fs from "fs";
import path from "path";

const BASE_URL = (process.env.LIVEMOTION_BASE_URL || "https://blibli123.com").replace(/\/$/, "");
const API_KEY = process.env.LIVEMOTION_API_KEY || "";
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;
const STATE_FILENAME = ".livemotion-state.json";

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
};

const EXT_BY_FORMAT = {
  pvt: ".pvt.zip",
  ios: "-ios.zip",
  mp4: ".mp4",
  mov: ".MOV",
  photo: ".JPG",
};

const BOOLEAN_FLAGS = new Set([
  "dry-run",
  "dry_run",
  "camera-protect",
  "camera_protect",
  "wait",
  "force",
  "help",
]);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (BOOLEAN_FLAGS.has(key) || next === undefined || next.startsWith("--")) {
          flags[key] = "true";
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { cmd: positional[0] || "help", files: positional.slice(1), flags };
}

function isTruthyFlag(val) {
  return val === "true" || val === "1";
}

function authHeaders() {
  if (!API_KEY) {
    console.error("错误: 请先设置环境变量 LIVEMOTION_API_KEY='lk-...'");
    process.exit(1);
  }
  return { Authorization: `Bearer ${API_KEY}` };
}

function isSameOriginUrl(targetUrl) {
  try {
    return new URL(targetUrl).origin === new URL(BASE_URL).origin;
  } catch {
    return false;
  }
}

async function safeReadJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 200) || `HTTP ${res.status}` };
  }
}

function validateInputImageFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} 文件不存在: ${filePath}`);
  }
  const st = fs.statSync(filePath);
  if (!st.isFile() || st.size === 0) {
    throw new Error(`${label} 不是有效图片文件或大小为 0: ${filePath}`);
  }
  if (st.size > MAX_IMAGE_BYTES) {
    throw new Error(`${label} 超过 24MB 单图上限: ${filePath}`);
  }
}

function fileToTypedBlob(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_BY_EXT[ext] || "application/octet-stream";
  return new Blob([buf], { type });
}

function sanitizeStem(imagePath) {
  return (
    path
      .basename(imagePath, path.extname(imagePath))
      .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_")
      .slice(0, 40) || "live"
  );
}

function getStateFilePath(outDir) {
  return path.join(outDir, STATE_FILENAME);
}

function loadState(outDir) {
  const statePath = getStateFilePath(outDir);
  if (!fs.existsSync(statePath)) {
    return { version: 1, batches: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.batches) {
      return parsed;
    }
  } catch {
    // ignore corrupt state file
  }
  return { version: 1, batches: {} };
}

function saveState(outDir, state) {
  fs.mkdirSync(outDir, { recursive: true });
  const statePath = getStateFilePath(outDir);
  const tmpPath = `${statePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmpPath, statePath);
}

function upsertBatchState(outDir, batchRecord) {
  const state = loadState(outDir);
  state.lastBatchId = batchRecord.batchId;
  state.batches[batchRecord.batchId] = {
    ...batchRecord,
    updatedAt: new Date().toISOString(),
  };
  saveState(outDir, state);
}

async function cmdMe() {
  const res = await fetch(`${BASE_URL}/api/openapi/v1/me`, { headers: authHeaders() });
  const data = await safeReadJson(res);
  if (!res.ok) {
    console.error("请求失败:", data.error || res.statusText);
    process.exit(1);
  }
  console.log(JSON.stringify(data, null, 2));
}

async function cmdCapabilities() {
  const res = await fetch(`${BASE_URL}/api/openapi/v1/live-photos/capabilities`);
  const data = await safeReadJson(res);
  if (!res.ok) {
    console.error("获取模型能力失败:", data.error || res.statusText);
    process.exit(1);
  }
  console.log(JSON.stringify(data, null, 2));
}

async function fetchAccountProfileOptional() {
  if (!API_KEY) return null;
  try {
    const res = await fetch(`${BASE_URL}/api/openapi/v1/me`, { headers: authHeaders() });
    if (!res.ok) return null;
    return await safeReadJson(res);
  } catch {
    return null;
  }
}

function resolveChunkSizeFromProfile(me) {
  const tier = String(me?.user?.membership_tier || me?.membership_tier || "").toLowerCase();
  const role = String(me?.user?.role || me?.role || "").toLowerCase();
  if (role === "admin" || tier === "creator" || tier === "pro" || tier === "matrix") {
    return 9;
  }
  if (tier === "free" || tier === "trial") {
    return 1;
  }
  return 9;
}

async function detectMaxBatchChunkSize() {
  const me = await fetchAccountProfileOptional();
  return resolveChunkSizeFromProfile(me);
}

async function fetchTaskStatus(reqId) {
  const res = await fetch(`${BASE_URL}/api/openapi/v1/live-photos/${reqId}`, {
    headers: authHeaders(),
  });
  const body = await safeReadJson(res);
  return { ok: res.ok, status: res.status, data: body };
}

async function downloadTaskArtifact(tData, outDir, format, indexNum, origStem, force = false) {
  const extSuffix = EXT_BY_FORMAT[format] || ".pvt.zip";
  const globalIdx = String(indexNum).padStart(2, "0");
  const outPath = path.join(outDir, `${globalIdx}_${origStem}_${tData.request_id.slice(0, 8)}${extSuffix}`);

  if (!force && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    console.log(`  ↷ 已存在，跳过下载: ${outPath}`);
    return { ok: true, outPath, skipped: true };
  }

  const dlUrl = tData?.downloads?.[format] || tData?.downloads?.pvt;
  if (!dlUrl) {
    return { ok: false, error: "无可用下载链接" };
  }

  const dlHeaders = isSameOriginUrl(dlUrl) ? authHeaders() : {};
  const dlRes = await fetch(dlUrl, { headers: dlHeaders });
  if (!dlRes.ok) {
    return { ok: false, error: `HTTP ${dlRes.status}` };
  }

  fs.mkdirSync(outDir, { recursive: true });
  const arrBuf = await dlRes.arrayBuffer();
  fs.writeFileSync(outPath, Buffer.from(arrBuf));
  console.log(`  ⬇ 已保存产物: ${outPath}`);
  return { ok: true, outPath, skipped: false };
}

async function pollTasksUntilDone(requestIds, onTaskDone) {
  const pending = new Set(requestIds);
  const finalTasks = new Map();
  const deadlineMs = Date.now() + POLL_TIMEOUT_MS;

  while (pending.size > 0) {
    if (Date.now() > deadlineMs) {
      for (const reqId of Array.from(pending)) {
        const timeoutObj = {
          request_id: reqId,
          status: "failed",
          error_message: "客户端轮询等待超过 10 分钟超时",
        };
        finalTasks.set(reqId, timeoutObj);
        pending.delete(reqId);
        if (onTaskDone) onTaskDone(reqId, timeoutObj);
      }
      break;
    }

    await new Promise((r) => setTimeout(r, 2000));
    for (const reqId of Array.from(pending)) {
      try {
        const pollRes = await fetchTaskStatus(reqId);
        if (!pollRes.ok) {
          if (pollRes.status === 401 || pollRes.status === 403 || pollRes.status === 404) {
            pending.delete(reqId);
            const failObj = {
              request_id: reqId,
              status: "failed",
              error_message: pollRes.data?.error || `HTTP ${pollRes.status}`,
            };
            finalTasks.set(reqId, failObj);
            if (onTaskDone) onTaskDone(reqId, failObj);
          }
          continue;
        }
        const tData = pollRes.data;
        if (tData.status === "completed" || tData.status === "failed") {
          pending.delete(reqId);
          finalTasks.set(reqId, tData);
          console.log(
            `  [${tData.status.toUpperCase()}] ${reqId} (${
              tData.status === "completed" ? `UUID=${tData.asset_uuid}` : tData.error_message
            })`
          );
          if (onTaskDone) onTaskDone(reqId, tData);
        }
      } catch {
        // Transient network hiccup: retry on next poll tick without losing completed siblings
      }
    }
  }

  return finalTasks;
}

async function submitChunkAndWait(chunkItems, globalStartIndex, options) {
  const fd = new FormData();
  fd.set("mode", options.mode);
  fd.set("model_code", options.model);
  fd.set("quality", options.quality);
  fd.set("action", options.action);
  if (options.duration) fd.set("duration_sec", String(options.duration));
  if (options.amplitude) fd.set("motion_amplitude", options.amplitude);
  if (options.effect !== undefined) fd.set("effect", String(options.effect));
  if (options.cameraProtect) fd.set("camera_protect", "true");
  if (options.title) fd.set("title", options.title);

  const prompts = [];
  for (let i = 0; i < chunkItems.length; i++) {
    const item = chunkItems[i];
    const filename = path.basename(item.image);
    fd.append("images", fileToTypedBlob(item.image), filename);
    prompts.push(item.prompt || "");

    if (item.tail_image) {
      fd.append(`tail_${i}`, fileToTypedBlob(item.tail_image), path.basename(item.tail_image));
    }
  }
  fd.set("prompts_json", JSON.stringify(prompts));

  const res = await fetch(`${BASE_URL}/api/openapi/v1/live-photos`, {
    method: "POST",
    headers: authHeaders(),
    body: fd,
  });
  const data = await safeReadJson(res);
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }

  console.log(
    `✓ 已提交批次 ${data.batch_id}（共 ${data.tasks.length} 张 · 预扣 ${data.billed_points} 积分）`
  );
  console.log(`📱 iPhone 扫码一键保存链接: ${data.share_save_url}`);

  const orderedRequestIds = data.tasks.map((t) => t.request_id);
  const batchRecord = {
    batchId: data.batch_id,
    shareSaveUrl: data.share_save_url,
    billedPoints: data.billed_points,
    format: options.format,
    createdAt: new Date().toISOString(),
    tasks: orderedRequestIds.map((reqId, i) => ({
      requestId: reqId,
      index: globalStartIndex + i + 1,
      origStem: sanitizeStem(chunkItems[i].image),
      sourceImage: chunkItems[i].image,
      status: "queued",
      downloadedPath: null,
    })),
  };

  // Persist immediately so Ctrl+C / network drop can resume via `status` / `download`
  upsertBatchState(options.outDir, batchRecord);

  const finalTasks = await pollTasksUntilDone(orderedRequestIds, (reqId, tData) => {
    const entry = batchRecord.tasks.find((t) => t.requestId === reqId);
    if (entry) {
      entry.status = tData.status;
      if (tData.asset_uuid) entry.assetUuid = tData.asset_uuid;
      if (tData.error_message) entry.errorMessage = tData.error_message;
      upsertBatchState(options.outDir, batchRecord);
    }
  });

  // Download completed artifacts strictly preserving input submission order & original filename stem
  fs.mkdirSync(options.outDir, { recursive: true });
  const savedFiles = [];
  let completedCount = 0;
  let failedCount = 0;

  for (let i = 0; i < orderedRequestIds.length; i++) {
    const reqId = orderedRequestIds[i];
    const tData = finalTasks.get(reqId);
    const taskMeta = batchRecord.tasks[i];

    if (tData?.status === "completed") {
      const dl = await downloadTaskArtifact(
        tData,
        options.outDir,
        options.format,
        taskMeta.index,
        taskMeta.origStem,
        false
      );
      if (dl.ok) {
        savedFiles.push(dl.outPath);
        taskMeta.downloadedPath = dl.outPath;
        completedCount++;
      } else {
        failedCount++;
        console.error(`  ✗ 下载产物失败 (${reqId}): ${dl.error}`);
      }
    } else {
      failedCount++;
    }
  }
  upsertBatchState(options.outDir, batchRecord);

  return {
    batchId: data.batch_id,
    shareSaveUrl: data.share_save_url,
    savedFiles,
    completedCount,
    failedCount,
  };
}

async function runDryRun(jobItems, options) {
  let caps = null;
  try {
    const capRes = await fetch(`${BASE_URL}/api/openapi/v1/live-photos/capabilities`);
    if (capRes.ok) caps = await safeReadJson(capRes);
  } catch {
    // fallback to default estimates
  }

  const me = await fetchAccountProfileOptional();
  const maxChunkSize = resolveChunkSizeFromProfile(me);
  const tier = String(me?.user?.membership_tier || me?.membership_tier || "unknown").toLowerCase();
  const balance =
    typeof me?.user?.points_balance === "number"
      ? me.user.points_balance
      : typeof me?.points_balance === "number"
      ? me.points_balance
      : null;

  let basePerImage = 0;
  if (options.mode === "ai") {
    const matched = caps?.ai_models?.find((m) => m.model_code === options.model) || caps?.ai_models?.[0];
    if (tier === "free" || tier === "trial") {
      basePerImage = 5;
    } else if (matched?.pricing) {
      basePerImage = options.quality === "hd" ? matched.pricing.hd : matched.pricing.fluent;
    } else {
      basePerImage = options.quality === "hd" ? 8 : 5;
    }
  }
  const protectPerImage = options.cameraProtect
    ? caps?.camera_protect?.points_per_image || 3
    : 0;
  const perImage = basePerImage + protectPerImage;
  const totalEstimated = perImage * jobItems.length;
  const batchCount = Math.ceil(jobItems.length / maxChunkSize);

  const summary = {
    dry_run: true,
    base_url: BASE_URL,
    total_images: jobItems.length,
    batch_chunks: batchCount,
    max_chunk_size: maxChunkSize,
    mode: options.mode,
    model: options.model,
    quality: options.quality,
    format: options.format,
    camera_protect: options.cameraProtect,
    estimated_points_per_image: perImage,
    estimated_total_points: totalEstimated,
    account_tier: tier,
    current_points_balance: balance,
    balance_sufficient: balance === null ? null : balance >= totalEstimated,
    out_dir: options.outDir,
  };

  console.log(JSON.stringify(summary, null, 2));
  if (balance !== null && balance < totalEstimated) {
    console.error(
      `\n⚠️ 预估需要 ${totalEstimated} 积分，当前账户余额仅 ${balance} 积分，请先充值或减少图片数量。`
    );
    process.exit(1);
  }
}

async function cmdGenerate(files, flags) {
  const mode = flags.mode || "ai";
  const model = flags.model || "live_pro";
  const quality = flags.quality || "fluent";
  const format = (flags.format || "pvt").toLowerCase();
  const duration = flags.duration ? parseInt(flags.duration, 10) : undefined;
  const amplitude = flags.amplitude || undefined;
  const effect = flags.effect !== undefined ? parseInt(flags.effect, 10) : undefined;
  const cameraProtect =
    isTruthyFlag(flags["camera-protect"]) || isTruthyFlag(flags.camera_protect);
  const dryRun = isTruthyFlag(flags["dry-run"]) || isTruthyFlag(flags.dry_run);
  const defaultPrompt = flags.prompt || "";
  const action = flags.action || (defaultPrompt ? "custom" : "natural");
  const outDir = path.resolve(process.cwd(), flags.out || "./live_outputs");
  const title = flags.title || "";

  if (!EXT_BY_FORMAT[format]) {
    console.error(`不支持的 --format '${format}'，可选: pvt | ios | mp4 | mov | photo`);
    process.exit(1);
  }

  let jobItems = [];
  if (flags.manifest) {
    const manifestFull = path.resolve(process.cwd(), flags.manifest);
    if (!fs.existsSync(manifestFull)) {
      console.error(`清单文件不存在: ${manifestFull}`);
      process.exit(1);
    }
    const raw = JSON.parse(fs.readFileSync(manifestFull, "utf8"));
    jobItems = raw.map((entry) => ({
      image: path.resolve(process.cwd(), entry.image),
      tail_image: entry.tail_image ? path.resolve(process.cwd(), entry.tail_image) : null,
      prompt: entry.prompt ?? defaultPrompt,
    }));
  } else {
    jobItems = files.map((f) => ({
      image: path.resolve(process.cwd(), f),
      tail_image: flags.tail ? path.resolve(process.cwd(), flags.tail) : null,
      prompt: defaultPrompt,
    }));
  }

  if (jobItems.length === 0) {
    console.error("请通过参数指定图片路径或 --manifest jobs.json");
    process.exit(1);
  }

  // Pre-validate ALL input & tail images BEFORE submitting Batch 1 so points are never partially spent on broken paths!
  for (let i = 0; i < jobItems.length; i++) {
    validateInputImageFile(jobItems[i].image, `第 ${i + 1} 张主图`);
    if (jobItems[i].tail_image) {
      validateInputImageFile(jobItems[i].tail_image, `第 ${i + 1} 张尾帧图 (tail_image)`);
    }
  }

  const options = {
    mode,
    model,
    quality,
    format,
    duration,
    amplitude,
    effect,
    cameraProtect,
    action,
    outDir,
    title,
  };

  if (dryRun) {
    await runDryRun(jobItems, options);
    return;
  }

  const maxChunkSize = await detectMaxBatchChunkSize();
  const results = [];
  let totalCompleted = 0;
  let totalFailed = 0;

  for (let i = 0; i < jobItems.length; i += maxChunkSize) {
    const chunk = jobItems.slice(i, i + maxChunkSize);
    const res = await submitChunkAndWait(chunk, i, options);
    results.push(res);
    totalCompleted += res.completedCount;
    totalFailed += res.failedCount;
  }

  if (totalFailed > 0) {
    console.error(
      `\n⚠️ 批量任务执行结束：成功 ${totalCompleted} 张，失败 ${totalFailed} 张（失败任务积分已自动退回）`
    );
    process.exit(1);
  }

  console.log(
    `\n✅ 批量实况生成全部完成！共成功保存 ${totalCompleted} 张（${results.length} 个批次）`
  );
}

function resolveBatchOrTaskTargets(targetId, outDir) {
  const state = loadState(outDir);
  const id = targetId || state.lastBatchId;
  if (!id) {
    throw new Error(
      `未指定 batch_id / request_id，且 ${getStateFilePath(outDir)} 中没有历史批次记录`
    );
  }
  if (state.batches[id]) {
    return { kind: "batch", batch: state.batches[id], state };
  }
  return {
    kind: "single",
    batch: {
      batchId: id,
      format: "pvt",
      tasks: [{ requestId: id, index: 1, origStem: "live", status: "unknown", downloadedPath: null }],
    },
    state,
  };
}

async function cmdStatus(files, flags) {
  const outDir = path.resolve(process.cwd(), flags.out || "./live_outputs");
  const target = resolveBatchOrTaskTargets(files[0], outDir);
  const items = [];

  for (const taskMeta of target.batch.tasks) {
    const res = await fetchTaskStatus(taskMeta.requestId);
    if (!res.ok) {
      items.push({
        request_id: taskMeta.requestId,
        status: "error",
        error: res.data?.error || `HTTP ${res.status}`,
      });
      continue;
    }
    taskMeta.status = res.data.status;
    if (res.data.asset_uuid) taskMeta.assetUuid = res.data.asset_uuid;
    items.push({
      index: taskMeta.index,
      request_id: taskMeta.requestId,
      status: res.data.status,
      progress_stage: res.data.progress_stage,
      asset_uuid: res.data.asset_uuid || null,
      error_message: res.data.error_message || null,
      downloaded: Boolean(taskMeta.downloadedPath && fs.existsSync(taskMeta.downloadedPath)),
    });
  }

  if (target.kind === "batch") {
    upsertBatchState(outDir, target.batch);
  }

  console.log(
    JSON.stringify(
      {
        id: target.batch.batchId,
        share_save_url: target.batch.shareSaveUrl || null,
        tasks: items,
      },
      null,
      2
    )
  );
}

async function cmdDownload(files, flags) {
  const outDir = path.resolve(process.cwd(), flags.out || "./live_outputs");
  const target = resolveBatchOrTaskTargets(files[0], outDir);
  const format = (flags.format || target.batch.format || "pvt").toLowerCase();
  const wait = isTruthyFlag(flags.wait);
  const force = isTruthyFlag(flags.force);

  if (!EXT_BY_FORMAT[format]) {
    console.error(`不支持的 --format '${format}'，可选: pvt | ios | mp4 | mov | photo`);
    process.exit(1);
  }

  const reqIds = target.batch.tasks.map((t) => t.requestId);
  let taskResults = new Map();

  if (wait) {
    console.log(`⏳ 等待批次 ${target.batch.batchId} 中的任务完成...`);
    taskResults = await pollTasksUntilDone(reqIds);
  } else {
    for (const reqId of reqIds) {
      const res = await fetchTaskStatus(reqId);
      if (res.ok) {
        taskResults.set(reqId, res.data);
      } else {
        taskResults.set(reqId, {
          request_id: reqId,
          status: "failed",
          error_message: res.data?.error || `HTTP ${res.status}`,
        });
      }
    }
  }

  let okCount = 0;
  let pendingCount = 0;
  let failCount = 0;

  for (const taskMeta of target.batch.tasks) {
    const tData = taskResults.get(taskMeta.requestId);
    if (!tData) {
      failCount++;
      continue;
    }
    taskMeta.status = tData.status;
    if (tData.status === "completed") {
      const dl = await downloadTaskArtifact(
        tData,
        outDir,
        format,
        taskMeta.index,
        taskMeta.origStem,
        force
      );
      if (dl.ok) {
        taskMeta.downloadedPath = dl.outPath;
        okCount++;
      } else {
        failCount++;
        console.error(`  ✗ 下载失败 (${taskMeta.requestId}): ${dl.error}`);
      }
    } else if (tData.status === "failed") {
      failCount++;
      console.error(`  ✗ 任务已失败 (${taskMeta.requestId}): ${tData.error_message || "unknown"}`);
    } else {
      pendingCount++;
      console.log(`  ⏳ 仍在处理中 (${taskMeta.requestId}): ${tData.status}（可加 --wait 等待完成）`);
    }
  }

  if (target.kind === "batch") {
    upsertBatchState(outDir, target.batch);
  }

  if (failCount > 0) {
    console.error(`\n⚠️ 下载汇总：成功 ${okCount}，处理中 ${pendingCount}，失败 ${failCount}`);
    process.exit(1);
  }
  console.log(`\n✅ 下载汇总：成功 ${okCount}，处理中 ${pendingCount}`);
}

async function main() {
  const { cmd, files, flags } = parseArgs(process.argv.slice(2));
  if (cmd === "me") return cmdMe();
  if (cmd === "capabilities") return cmdCapabilities();
  if (cmd === "generate") return cmdGenerate(files, flags);
  if (cmd === "status") return cmdStatus(files, flags);
  if (cmd === "download") return cmdDownload(files, flags);

  console.log(`用法:
  livemotion-cli.mjs me
  livemotion-cli.mjs capabilities
  livemotion-cli.mjs generate [选项] <img1.jpg> [img2.jpg ...]
  livemotion-cli.mjs status [batch_id|request_id] [--out ./live_outputs]
  livemotion-cli.mjs download [batch_id|request_id] [--out ./live_outputs] [--format pvt] [--wait] [--force]

选项:
  --mode <ai|live>               生成模式：ai 指定动作 / live 免费微运镜（默认: ai）
  --model <live_standard|live_pro|live_max>
  --quality <fluent|hd>          清晰度：fluent 标清 / hd 高清（默认: fluent）
  --duration <2|3|5>             时长秒数（专业运营及以上支持 2/3/5s）
  --amplitude <subtle|normal|dynamic> 动作幅度
  --effect <0..11>               免费微动运镜编号（mode=live 时生效）
  --camera-protect               开启 VIP 原片级光学质感增强（+3 积分/张）
  --format <pvt|ios|mp4|mov|photo> 下载产物格式（默认: pvt）
  --prompt "指定动作描述"         自然语言动作指令
  --tail <tail.jpg>              可选结束帧图片（首尾帧过渡）
  --manifest <jobs.json>         逐张指定不同动作与尾帧的 JSON 清单
  --dry-run                      仅校验文件并预估总积分与分批计划，不提交扣费
  --out <./live_outputs>         产物输出目录（同时保存 .livemotion-state.json 支持断点续传）`);
}

main().catch((err) => {
  console.error("执行异常:", err.message || err);
  process.exit(1);
});
