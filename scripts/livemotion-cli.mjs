#!/usr/bin/env node
/**
 * LiveMotion Batch CLI — Built-in OpenAPI client for automated custom-motion Live Photo (.pvt / JPG+MOV) generation
 */
import fs from "fs";
import path from "path";

const BASE_URL = (process.env.LIVEMOTION_BASE_URL || "https://blibli123.com").replace(/\/$/, "");
const API_KEY = process.env.LIVEMOTION_API_KEY || "";
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;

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
        if (next === undefined || next.startsWith("--")) {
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

async function detectMaxBatchChunkSize() {
  try {
    const res = await fetch(`${BASE_URL}/api/openapi/v1/me`, { headers: authHeaders() });
    if (!res.ok) return 9;
    const me = await safeReadJson(res);
    const tier = String(me?.user?.membership_tier || me?.membership_tier || "").toLowerCase();
    const role = String(me?.user?.role || me?.role || "").toLowerCase();
    if (role === "admin" || tier === "creator" || tier === "pro" || tier === "matrix") {
      return 9;
    }
    if (tier === "free" || tier === "trial") {
      return 1;
    }
  } catch {
    // fallback to default batch size
  }
  return 9;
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
  const pending = new Set(orderedRequestIds);
  const finalTasks = new Map();
  const deadlineMs = Date.now() + POLL_TIMEOUT_MS;

  while (pending.size > 0) {
    if (Date.now() > deadlineMs) {
      for (const reqId of Array.from(pending)) {
        finalTasks.set(reqId, {
          request_id: reqId,
          status: "failed",
          error_message: "客户端轮询等待超过 10 分钟超时",
        });
        pending.delete(reqId);
      }
      break;
    }

    await new Promise((r) => setTimeout(r, 2000));
    for (const reqId of Array.from(pending)) {
      try {
        const pollRes = await fetch(`${BASE_URL}/api/openapi/v1/live-photos/${reqId}`, {
          headers: authHeaders(),
        });
        if (!pollRes.ok) {
          if (pollRes.status === 401 || pollRes.status === 403 || pollRes.status === 404) {
            const errBody = await safeReadJson(pollRes);
            pending.delete(reqId);
            finalTasks.set(reqId, {
              request_id: reqId,
              status: "failed",
              error_message: errBody.error || `HTTP ${pollRes.status}`,
            });
          }
          continue;
        }
        const tData = await safeReadJson(pollRes);
        if (tData.status === "completed" || tData.status === "failed") {
          pending.delete(reqId);
          finalTasks.set(reqId, tData);
          console.log(
            `  [${tData.status.toUpperCase()}] ${reqId} (${
              tData.status === "completed" ? `UUID=${tData.asset_uuid}` : tData.error_message
            })`
          );
        }
      } catch {
        // Transient network hiccup: retry on next poll tick without losing completed siblings
      }
    }
  }

  // Download completed artifacts strictly preserving input submission order & original filename stem!
  fs.mkdirSync(options.outDir, { recursive: true });
  const savedFiles = [];
  let completedCount = 0;
  let failedCount = 0;
  const extSuffix = EXT_BY_FORMAT[options.format] || ".pvt.zip";

  for (let i = 0; i < orderedRequestIds.length; i++) {
    const reqId = orderedRequestIds[i];
    const tData = finalTasks.get(reqId);
    const item = chunkItems[i];
    const globalIdx = String(globalStartIndex + i + 1).padStart(2, "0");
    const origStem =
      path
        .basename(item.image, path.extname(item.image))
        .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_")
        .slice(0, 40) || "live";

    const dlUrl = tData?.downloads?.[options.format] || tData?.downloads?.pvt;
    if (tData?.status === "completed" && dlUrl) {
      const dlHeaders = isSameOriginUrl(dlUrl) ? authHeaders() : {};
      const dlRes = await fetch(dlUrl, { headers: dlHeaders });
      if (dlRes.ok) {
        const arrBuf = await dlRes.arrayBuffer();
        const outPath = path.join(
          options.outDir,
          `${globalIdx}_${origStem}_${reqId.slice(0, 8)}${extSuffix}`
        );
        fs.writeFileSync(outPath, Buffer.from(arrBuf));
        savedFiles.push(outPath);
        completedCount++;
        console.log(`  ⬇ 已保存产物: ${outPath}`);
      } else {
        failedCount++;
        console.error(`  ✗ 下载产物失败 (${reqId}): HTTP ${dlRes.status}`);
      }
    } else {
      failedCount++;
    }
  }

  return {
    batchId: data.batch_id,
    shareSaveUrl: data.share_save_url,
    savedFiles,
    completedCount,
    failedCount,
  };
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
    flags["camera-protect"] === "true" ||
    flags["camera-protect"] === "1" ||
    flags.camera_protect === "true" ||
    flags.camera_protect === "1";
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

  const maxChunkSize = await detectMaxBatchChunkSize();
  const results = [];
  let totalCompleted = 0;
  let totalFailed = 0;

  for (let i = 0; i < jobItems.length; i += maxChunkSize) {
    const chunk = jobItems.slice(i, i + maxChunkSize);
    const res = await submitChunkAndWait(chunk, i, {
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
    });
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

async function main() {
  const { cmd, files, flags } = parseArgs(process.argv.slice(2));
  if (cmd === "me") return cmdMe();
  if (cmd === "capabilities") return cmdCapabilities();
  if (cmd === "generate") return cmdGenerate(files, flags);

  console.log(`用法:
  livemotion-cli.mjs me
  livemotion-cli.mjs capabilities
  livemotion-cli.mjs generate [选项] <img1.jpg> [img2.jpg ...]

选项:
  --mode <ai|live>               生成模式：ai 指定动作 / live 免费微运镜（默认: ai）
  --model <live_standard|live_pro|live_max>
  --quality <fluent|hd>          清晰度：fluent 标清 / hd 高清（默认: fluent）
  --duration <2|3|5>             时长秒数（专业运营及以上支持 2/3/5s）
  --amplitude <subtle|normal|dynamic> 动作幅度
  --effect <0..11>               免费微动运镜编号（mode=live 时生效）
  --camera-protect               开启 VIP 原相机无痕保护（+3 积分/张）
  --format <pvt|ios|mp4|mov|photo> 下载产物格式（默认: pvt）
  --prompt "指定动作描述"         自然语言动作指令
  --tail <tail.jpg>              可选结束帧图片（首尾帧过渡）
  --manifest <jobs.json>         逐张指定不同动作与尾帧的 JSON 清单
  --out <./live_outputs>         产物输出目录`);
}

main().catch((err) => {
  console.error("执行异常:", err.message || err);
  process.exit(1);
});
