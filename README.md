# 灵动实况 LiveMotion — AI Agent Skill & OpenAPI 客户端

> **静态图片转动态图 & 原生 Apple Live Photo 实况图工具（支持小红书 100% 识别 LIVE 标）**
>
> 官方网站：[https://blibli123.com](https://blibli123.com) ｜ 在线导演台：[https://blibli123.com/studio](https://blibli123.com/studio) ｜ 实况教程中心：[https://blibli123.com/guides](https://blibli123.com/guides) ｜ 开发者中心：[https://blibli123.com/developer](https://blibli123.com/developer)

本仓库是 **灵动实况（LiveMotion）** 官方开源的 **AI Agent Skill 与零依赖命令行客户端**，让你无需手动打开网页，直接通过命令行或主流 AI 助手（Claude Code、Gemini CLI、Antigravity、阿里千问 Qwen Code、OpenAI Codex、WorkBuddy）一句话将本地静态照片批量转为原生 Apple `.pvt` 实况照片与配对 `JPG + MOV`。

---

## 核心特性

- **静态图片转动态图（指定细微动作）**：用自然语言指定眨眼、微笑、发丝轻拂、精华滴落、热气升腾等动作，保持五官与产品外观自然还原。
- **原生 Apple Live Photo 双格式交付**：同步产出 Mac 隔空投送专用的 `.pvt` 实况包与 Windows 爱思助手专用的配对 `JPG + MOV`，导入 iPhone 系统相册与小红书 100% 点亮原生 **LIVE** 标。
- **1~9 张九宫格批量并发**：支持命令行清单（`manifest.json`）逐张指定不同动作，并支持首尾帧过渡控制。
- **与网页端共享同一积分池**：不收额外 API 接入费，生成失败 100% 自动秒退积分。

---

## 快速开始（30 秒安装）

### 方式一：一键安装（macOS / Linux）

```bash
curl -fsSL https://blibli123.com/openapi/install.sh | bash
```

### 方式二：手动安装到指定 AI 客户端

将本仓库中的 `SKILL.md` 与 `scripts/livemotion-cli.mjs` 放入对应客户端的全局 Skills 目录：

| AI 客户端 | 全局 Skill 安装目录 |
| :--- | :--- |
| **Claude Code** | `~/.claude/skills/livemotion-batch/` |
| **Gemini CLI** | `~/.gemini/skills/livemotion-batch/` |
| **Antigravity** | `~/.gemini/config/skills/livemotion-batch/` |
| **阿里千问（Qwen Code）** | `~/.qwen/skills/livemotion-batch/` |
| **OpenAI Codex CLI** | `~/.codex/skills/livemotion-batch/` |
| **WorkBuddy** | `~/.workbuddy/skills/livemotion-batch/` |

---

## 配置 API Key

1. 登录灵动实况官网：[https://blibli123.com/developer](https://blibli123.com/developer)（新用户注册即赠试用积分）。
2. 新建一个 `lk-` 开头的专属 API Key，写入环境变量：

```bash
export LIVEMOTION_BASE_URL="https://blibli123.com"
export LIVEMOTION_API_KEY="lk-你的专属密钥"
```

---

## 使用示例

### 1. 查询当前账户余额与可用模型

```bash
node scripts/livemotion-cli.mjs me
node scripts/livemotion-cli.mjs capabilities
```

### 2. 单张或多张静态照片转原生实况图

```bash
node scripts/livemotion-cli.mjs generate \
  --model live_pro \
  --quality fluent \
  --prompt "微风轻柔吹拂发丝，人物自然轻轻眨眼微笑" \
  --out ./live_outputs \
  ./photo1.jpg ./photo2.jpg
```

### 3. 通过 JSON 清单为九宫格逐张指定动作

```json
[
  {
    "image": "./skincare.jpg",
    "prompt": "滴管尖端缓缓滴落一滴清透精华，瓶身光线轻柔流动"
  },
  {
    "image": "./coffee.jpg",
    "prompt": "杯口缓缓升起细腻热气，咖啡液面有轻微反光微动"
  }
]
```

```bash
# 先预估积分并校验图片（不扣费）
node scripts/livemotion-cli.mjs generate \
  --model live_pro \
  --quality hd \
  --manifest ./jobs.json \
  --out ./live_outputs \
  --dry-run

# 正式提交并自动保存产物（若中断可通过 status / download 断点续传）
node scripts/livemotion-cli.mjs generate \
  --model live_pro \
  --quality hd \
  --manifest ./jobs.json \
  --out ./live_outputs

node scripts/livemotion-cli.mjs status --out ./live_outputs
node scripts/livemotion-cli.mjs download --out ./live_outputs --wait
```

---

## 实用实况图教程与避坑指南

- [静态图片转动态图工具怎么选？AI 让照片动起来并直出原生实况图](https://blibli123.com/guides/static-image-to-motion-tool)
- [静态照片怎么转成小红书 Live 实况图？（2026 完整无损教程）](https://blibli123.com/guides/photo-to-xiaohongshu-live)
- [为什么视频转实况发小红书不亮 LIVE 标？5 个常见原因与解决方法](https://blibli123.com/guides/xiaohongshu-no-live-badge-fix)
- [.pvt 是什么文件？Mac 隔空投送 .pvt 实况包导入 iPhone 相册教程](https://blibli123.com/guides/mac-airdrop-pvt-to-iphone)
- [Windows 电脑怎么把实况照片（JPG+MOV）批量导入 iPhone 相册？](https://blibli123.com/guides/windows-import-live-photo-iphone)

---

## License

本仓库仅包含 **灵动实况（LiveMotion）** 客户端调用脚本与 Skill 定义文档，采用 MIT License。
