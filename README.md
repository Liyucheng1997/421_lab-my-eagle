# Magpie 素材库

参照 Eagle 做的本地素材管理工具。图片、视频、设计稿、字体都放进一个素材库，按文件夹、标签、颜色、评分随时找到。

名字取自喜鹊：喜欢收集亮晶晶的东西。

## 功能

- **[手机互联（预览）](docs/手机互联.md)**：安卓手机扫码配对，局域网浏览、预览、复制、移动和删除照片和视频，也能直接拖到电脑的任意文件夹，息屏后保持连接；iPhone / iPad 装上手机端也能这样无线连接（用 AppDrop 安装，不需要 Mac 和付费开发者账号），或者插数据线，不用装应用；实况照片连同视频一起导入
- **时光**：手机照片按天 / 按月排成时间线，右侧日历用当天的照片做封面，点一下跳到那天；让 AI 看着照片陪你回顾某一天、某个月或往年今天；也可以抽卡，随机翻开一张老照片听 AI 讲讲当时。范围可选相机相册或全部照片

- **导入**：拖入文件 / 文件夹（自动按目录结构建文件夹）、从浏览器拖图片、`Ctrl+V` 粘贴截图 / 复制的文件 / 图片网址、从网址下载
- **浏览**：瀑布流、自适应、网格三种布局，缩略图大小可调（`Ctrl` + 滚轮），只渲染可见区域，上万张也流畅
- **整理**：多级文件夹（拖动排序、嵌套、图标颜色）、标签（自动补全、批量编辑、重命名合并、星标）、1–5 星评分、注释、来源网址
- **查找**：搜索名称 / 标签 / 注释 / 网址；按主色、类型、标签、评分筛选；7 种排序；未分类、未标签、随机浏览
- **预览**：图片缩放拖动、视频音频播放、字体样张、PDF、文本；`←` `→` 切换
- **拖出**：把素材直接拖进 Photoshop、Figma、聊天软件或资源管理器；也能复制文件、复制图片、导出
- **回收站**：删除先进回收站，彻底删除也只是移到系统回收站（Mac 是废纸篓）
- **AI 助手**：按 `A` 召唤，结合画面和素材的名称、标签、注释做分析，特别适合油画——全面赏析、技法拆解（含临摹步骤）、构图与色彩、背景故事；可以继续追问，也能一键生成标签和简介写回素材库。默认 Opus 5.6，可在设置里换。两种接法在设置里选：**Claude 订阅**，用电脑上的 Claude Code 和你自己的订阅额度，需要先安装 Claude Code 并运行一次 `claude` 登录；**API Key**，填上 Claude API Key 就能用，不用装别的，按用量计费。Key 会加密存在本机
- **与 Eagle 通用**：素材库目录格式和 Eagle 的 `.library` 一致，可以直接打开 Eagle 素材库，反过来也一样
- 深浅色模式、自动更新

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `空格` | 预览 |
| `Enter` | 用默认程序打开 |
| `← → ↑ ↓` | 移动选中（`Shift` 扩选） |
| `1`–`5` / `0` | 评分 / 清除评分 |
| `Delete` | 删除 |
| `F2` | 重命名 |
| `Ctrl+A` / `Ctrl+C` / `Ctrl+V` | 全选 / 复制文件 / 粘贴导入 |
| `Ctrl+F` | 搜索 |
| `Ctrl+O` | 导入文件 |
| `Ctrl+Shift+N` | 新建文件夹 |
| `A` | 打开 / 关闭 AI 助手（预览时也可以用） |
| `Ctrl+I` | 显示 / 隐藏信息面板 |
| `Ctrl+,` | 设置 |

Mac 上把 `Ctrl` 换成 `⌘`；后退 / 前进是 `⌘[` / `⌘]`，触控板双指捏合调整缩略图大小。

## 下载

到 [Releases](https://github.com/Liyucheng1997/magpie/releases) 下载：

- `Magpie-Setup-x.y.z.exe`：安装版，**会自动更新**（后台下载，点“立即重启”完成）
- `Magpie-x.y.z-portable.exe`：便携版，免安装，有新版本时只提示去下载
- `Magpie-x.y.z-mac.dmg`：Mac 版，在 Apple 芯片（M1 及以后）上测试；也能装在 Intel Mac 上，但不再测试。1.7.0 起**会自动更新**（后台下载，点“立即重启”完成）

安装包没有代码签名，Windows SmartScreen 拦截时点“更多信息 → 仍要运行”。

### 在 Mac 上安装

1. 打开 dmg，把 Magpie 拖进“应用程序”。
2. 第一次打开会提示无法验证开发者：点“完成”，再到 系统设置 → 隐私与安全性，拉到底部点“仍要打开”。只需要做一次。
3. 如果提示“已损坏”，在终端运行 `xattr -cr /Applications/Magpie.app` 后再打开。

更新后第一次打开，系统可能会问能不能使用钥匙串里的“Magpie Safe Storage”（用来解开保存的 API Key），输入开机密码并点“始终允许”。其他功能和 Windows 版一样，素材库也通用：把整个 `.library` 文件夹复制过去就能打开。

## 素材库结构

```
我的素材.library/
  metadata.json          文件夹树、标签组
  tags.json              最近使用 / 星标标签
  mtime.json
  images/<ID>.info/
    metadata.json        名称、标签、文件夹、注释、评分、色板、尺寸…
    <名称>.<扩展名>       原文件
    <名称>_thumbnail.png 缩略图
```

## 开发

```bash
npm install
npm start          # 运行
npm run dev        # 运行并打开开发者工具
npm run icon       # 重新生成图标
npm run dist       # 打包安装版 + 便携版到 dist/
npm run dist:mac   # 打包 Mac 的 dmg（只能在 Mac 上运行）
```

发布新版本：改 `package.json` 的 `version`，`npm run dist`，再把四个文件一起上传：

```bash
gh release create v1.0.0 dist/Magpie-Setup-1.0.0.exe dist/Magpie-Setup-1.0.0.exe.blockmap dist/Magpie-1.0.0-portable.exe dist/latest.yml --title "Magpie 1.0.0" --notes-file notes.md
```

`latest.yml` 和 `.blockmap` 是自动更新用的，少了它们客户端检测不到新版本。

Mac 安装包由 GitHub Actions 打（`.github/workflows/mac.yml`）：Release 发布后自动打包，在 Apple 芯片的 Mac 上试运行一遍，通过后补传到那个 Release。

## 许可

MIT
