#!/usr/bin/env node
/**
 * LiveMotion Batch CLI — Built-in OpenAPI client for automated custom-motion Live Photo (.pvt) generation
 */
import fs from "fs";
import path from "path";

const BASE_URL = (process.env.LIVEMOTION_BASE_URL || "https://blibli123.com").replace(/\/$/, "");
const API_KEY = process.env.LIVEMOTION_API_KEY || "";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = "true";
      } else {
        flags[key] = next;
        i++;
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

async function cmdMe() {
  const res = await fetch(`${BASE_URL}/api/openapi/v1/me`, { headers: authHeaders() });
  const data = await res.json();
  if (!res.ok) {
    console.error("请求失败:", data.error || res.statusText);
    process.exit(1);
  }
  console.log(JSON.stringify(data, null, 2));
}

async function cmdCapabilities() {
  const res = await fetch(`${BASE_URL}/api/openapi/v1/live-photos/capabilities`);
  const data = await res.json();
  console.log(JSON.stringify(data, null, 2));
}

async function submitChunkAndWait(chunkItems, options) {
  const fd = new FormData();
  fd.set("mode", options.mode);
  fd.set("model_code", options.model);
  fd.set("quality", options.quality);
  fd.set("action", options.action);
  if (options.title) fd.set("title", options.title);

  const prompts = [];
  for (let i = 0; i < chunkItems.length; i++) {
    const item = chunkItems[i];
    const buf = fs.readFileSync(item.image);
    const filename = path.basename(item.image);
    fd.append("images", new Blob([buf]), filename);
    prompts.push(item.prompt || "");

    if (item.tail_image && fs.existsSync(item.tail_image)) {
      const tailBuf = fs.readFileSync(item.tail_image);
      fd.append(`tail_${i}`, new Blob([tailBuf]), path.basename(item.tail_image));
    }
  }
  fd.set("prompts_json", JSON.stringify(prompts));

  const res = await fetch(`${BASE_URL}/api/openapi/v1/live-photos`, {
    method: "POST",
    headers: authHeaders(),
    body: fd,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }

  console.log(
    `✓ 已提交批次 ${data.batch_id}（共 ${data.tasks.length} 张 · 预扣 ${data.billed_points} 积分）`
  );
  console.log(`📱 iPhone 扫码一键保存链接: ${data.share_save_url}`);

  // Poll all tasks in chunk until completed or failed
  const pending = new Set(data.tasks.map((t) => t.request_id));
  const finalTasks = new Map();

  while (pending.size > 0) {
    await new Promise((r) => setTimeout(r, 1500));
    for (const reqId of Array.from(pending)) {
      const pollRes = await fetch(`${BASE_URL}/api/openapi/v1/live-photos/${reqId}`, {
        headers: authHeaders(),
      });
      const tData = await pollRes.json();
      if (tData.status === "completed" || tData.status === "failed") {
        pending.delete(reqId);
        finalTasks.set(reqId, tData);
        console.log(
          `  [${tData.status.toUpperCase()}] ${reqId} (${
            tData.status === "completed" ? `UUID=${tData.asset_uuid}` : tData.error_message
          })`
        );
      }
    }
  }

  // Download completed .pvt.zip files
  fs.mkdirSync(options.outDir, { recursive: true });
  const savedFiles = [];
  let idx = 1;
  for (const [reqId, tData] of finalTasks.entries()) {
    if (tData.status === "completed" && tData.downloads?.pvt) {
      const dlRes = await fetch(tData.downloads.pvt, { headers: authHeaders() });
      if (dlRes.ok) {
        const arrBuf = await dlRes.arrayBuffer();
        const outPath = path.join(options.outDir, `live_${idx}_${reqId.slice(0, 8)}.pvt.zip`);
        fs.writeFileSync(outPath, Buffer.from(arrBuf));
        savedFiles.push(outPath);
        console.log(`  ⬇ 已保存实况包: ${outPath}`);
      }
    }
    idx++;
  }

  return {
    batchId: data.batch_id,
    shareSaveUrl: data.share_save_url,
    savedFiles,
  };
}

async function cmdGenerate(files, flags) {
  const mode = flags.mode || "ai";
  const model = flags.model || "live_pro";
  const quality = flags.quality || "fluent";
  const defaultPrompt = flags.prompt || "";
  const action = flags.action || (defaultPrompt ? "custom" : "natural");
  const outDir = path.resolve(process.cwd(), flags.out || "./live_outputs");
  const title = flags.title || "";

  let jobItems = [];
  if (flags.manifest) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), flags.manifest), "utf8"));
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

  // Automatically split into chunks of 9 images per batch
  const results = [];
  for (let i = 0; i < jobItems.length; i += 9) {
    const chunk = jobItems.slice(i, i + 9);
    const res = await submitChunkAndWait(chunk, {
      mode,
      model,
      quality,
      action,
      outDir,
      title,
    });
    results.push(res);
  }

  console.log("\n✅ 批量实况生成全部完成！共生成批次:", results.length);
}

async function main() {
  const { cmd, files, flags } = parseArgs(process.argv.slice(2));
  if (cmd === "me") return cmdMe();
  if (cmd === "capabilities") return cmdCapabilities();
  if (cmd === "generate") return cmdGenerate(files, flags);

  console.log(`用法:
  livemotion-cli.mjs me
  livemotion-cli.mjs capabilities
  livemotion-cli.mjs generate [--model live_pro] [--quality fluent|hd] [--prompt "指定动作"] [--manifest jobs.json] [--out ./live_outputs] <img1.jpg> [img2.jpg ...]`);
}

main().catch((err) => {
  console.error("执行异常:", err.message || err);
  process.exit(1);
});
