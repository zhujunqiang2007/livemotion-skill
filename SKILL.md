---
name: livemotion-batch
description: 调用灵动实况（LiveMotion）OpenAPI 单张或批量按指定动作生成 Apple 原生 .pvt 实况图包（导入 iPhone 相册与小红书 100% 识别 LIVE）。支持查询积分与模型档位、逐张独立指定动作 Prompt、首尾帧控制、文件夹批量并发生成及生成手机扫码保存链接。当用户需要通过命令行或自动化工作流批量把图片转成指定动作实况图时触发。
---

# 灵动实况（LiveMotion）自动化批量实况图 Skill

本 Skill 遵循跨客户端 **Agent Skills (`SKILL.md`) 开放标准**，内置零依赖命令行工具 `scripts/livemotion-cli.mjs`，可直接对接你部署的灵动实况服务端 OpenAPI（与网页端共享账户积分池，失败自动退分）。

## 1. 多客户端安装路径对照

将整个 `livemotion-batch` 文件夹放到对应 AI 客户端的全局 Skills 目录即可使用：

| AI 客户端 | 全局 Skill 安装目录 | 备注 |
| :--- | :--- | :--- |
| **WorkBuddy** | `~/.workbuddy/skills/livemotion-batch/` | 也可在线上 `/developer` 页面下载 `.zip` 通过界面上传 |
| **Gemini CLI** | `~/.gemini/skills/livemotion-batch/`（或 `~/.agents/skills/livemotion-batch/`） | 支持 `/skills` 查看 |
| **Antigravity** | `~/.gemini/config/skills/livemotion-batch/` | 全局生效 |
| **阿里千问（Qwen Code）** | `~/.qwen/skills/livemotion-batch/` | 启动时加 `--experimental-skills` 或在设置开启 |
| **OpenAI Codex CLI** | `~/.codex/skills/livemotion-batch/`（或 `~/.agents/skills/livemotion-batch/`） | 可用 `$livemotion-batch` 呼出 |
| **Claude Code** | `~/.claude/skills/livemotion-batch/` | 自动识别加载 |

## 2. 环境准备（持久化写入）

请前往网站 `/developer` 页面创建 `lk-...` 密钥，并**持久化写入环境变量**（避免关闭终端失效；切勿将明文密钥写进 `SKILL.md`）：

### macOS（`~/.zshrc`） / Linux（`~/.bashrc`）
```bash
cat << 'EOF' >> ~/.zshrc   # Linux bash 请改为 ~/.bashrc
export LIVEMOTION_BASE_URL="https://你的域名"   # 本地调试可填 http://localhost:3000
export LIVEMOTION_API_KEY="lk-你的专属密钥"
EOF
source ~/.zshrc
```

### Windows（PowerShell 用户级）
```powershell
[Environment]::SetEnvironmentVariable("LIVEMOTION_BASE_URL", "https://你的域名", "User")
[Environment]::SetEnvironmentVariable("LIVEMOTION_API_KEY", "lk-你的专属密钥", "User")
```

## 3. 常用命令速查

假设当前 Skill 目录位于 `<SKILL_DIR>`：

### 3.1 查询当前账号积分余额与配额
```bash
node <SKILL_DIR>/scripts/livemotion-cli.mjs me
```

### 3.2 查询可用 AI 实况模型档位与积分单价
```bash
node <SKILL_DIR>/scripts/livemotion-cli.mjs capabilities
```

### 3.3 单张或多张照片指定动作批量转 `.pvt` 实况包
```bash
node <SKILL_DIR>/scripts/livemotion-cli.mjs generate \
  --model live_pro \
  --quality fluent \
  --prompt "微风轻柔吹拂发丝，人物眼神自然眨眼带微笑" \
  --out ./live_outputs \
  ./photo1.jpg ./photo2.jpg
```

### 3.4 使用清单 JSON（每张照片不同指定动作 + 可选结束画面首尾帧）
创建 `jobs.json`：
```json
[
  {
    "image": "./cup.jpg",
    "prompt": "冰美式液体顺着杯壁缓缓注入，冰块轻盈上浮泛起细密气泡"
  },
  {
    "image": "./model_start.jpg",
    "tail_image": "./model_end.jpg",
    "prompt": "人物轻盈转身回眸微笑，裙摆随风自然舒展"
  }
]
```
先用 `--dry-run` 预估积分与校验文件，再正式执行批量生产：
```bash
node <SKILL_DIR>/scripts/livemotion-cli.mjs generate \
  --model live_pro \
  --quality hd \
  --manifest ./jobs.json \
  --out ./live_outputs \
  --dry-run

node <SKILL_DIR>/scripts/livemotion-cli.mjs generate \
  --model live_pro \
  --quality hd \
  --manifest ./jobs.json \
  --out ./live_outputs
```

### 3.5 断点续传（查询状态与补下产物）
提交后会在 `--out` 目录自动写入 `.livemotion-state.json`。若网络中断或手动退出，可随时恢复查询或下载（不传 ID 时默认操作最近一个批次）：
```bash
node <SKILL_DIR>/scripts/livemotion-cli.mjs status --out ./live_outputs
node <SKILL_DIR>/scripts/livemotion-cli.mjs download --out ./live_outputs --wait
```

> 常用附加参数：`--camera-protect`（开启 VIP 原片级光学质感增强，+3 分/张）、`--format <pvt|ios|mp4|mov|photo>`、`--duration <2|3|5>`、`--amplitude <subtle|normal|dynamic>`、`--mode live --effect <0..11>`。

## 4. 交付产物说明
- 命令执行完毕后，会在 `--out` 目录下自动保存每张照片对应的 **`xxx.pvt.zip`**（Apple 原生实况容器包）并输出 **iPhone 扫码一键保存链接（`share_save_url`）**。
- 在 Mac 上双击解压出 `.pvt` 隔空投送至 iPhone，或在 iPhone 扫码保存至系统「文件」App 解压存储图像，即可在系统相册与小红书直接点亮原生 **LIVE** 实况标。
