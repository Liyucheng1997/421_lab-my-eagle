// 发布新版本到 GitHub Releases，已安装的客户端会自动检测并更新
//   npm run release                         发布 package.json 里的当前版本
//   npm run release -- minor                先升版本号（patch | minor | major | 1.2.3），再发布
//   npm run release -- minor --notes x.md   用写好的发布说明（默认用上个版本以来的提交标题）
// 打包好后先静默更新本机已安装的版本，再推送、上传。安卓手机端 APK 能打包就一起上传。
// Mac 安装包只能在 Mac 上打：Release 发布后由 GitHub Actions（.github/workflows/mac.yml）打好再补传上去，约十来分钟。
// 需要已登录的 gh（gh auth login）；安装包较大，用 gh 上传比 electron-builder 自带的上传稳定
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs'

const run = (cmd, opts) => execSync(cmd, { stdio: 'inherit', ...opts })
const out = cmd => execSync(cmd, { encoding: 'utf8' }).trim()
const fail = msg => { console.error('\n✖ ' + msg); process.exit(1) }

const args = process.argv.slice(2)
const notesAt = args.indexOf('--notes')
const notesFile = notesAt >= 0 ? args.splice(notesAt, 2)[1] : null
const bump = args[0]

try { out('gh auth status') } catch { fail('需要先登录 GitHub：gh auth login') }
if (out('git status --porcelain')) fail('工作区有未提交的修改，请先提交。')
if (bump) run(`npm version ${bump} -m "v%s"`) // 自动提交并打 tag

const { version, productName } = JSON.parse(readFileSync('package.json', 'utf8'))
const tag = 'v' + version
if (out(`git ls-remote --tags origin ${tag}`)) fail(`${tag} 已经发布过，请升级版本号：npm run release -- patch`)
if (!out(`git tag -l ${tag}`)) run(`git tag ${tag}`)

console.log(`\n▶ 打包 ${tag}`)
run('npm run build:usb')
run('npx electron-builder --win --x64 --publish never')

// 安卓手机端：本机有 JDK 17 和 Android SDK 才打包
let apk = null
const gradle = readFileSync('android/app/build.gradle', 'utf8')
const phoneVersion = (gradle.match(/versionName '([^']+)'/) || [])[1]
const env = { ...process.env }
// Gradle 8.9 needs JDK 17: a system JAVA_HOME pointing at a newer JDK makes the build fail
if (existsSync('C:/Android/jdk17')) env.JAVA_HOME = 'C:\\Android\\jdk17'
if (!env.ANDROID_HOME && existsSync('F:/Android/Sdk')) env.ANDROID_HOME = 'F:\\Android\\Sdk'
try {
  console.log(`\n▶ 打包安卓手机端 ${phoneVersion}`)
  run('.\\gradlew.bat assemblePreview -q', { cwd: 'android', env })
  apk = `dist/Magpie-Phone-Android-${phoneVersion}.apk`
  copyFileSync('android/app/build/outputs/apk/preview/app-preview.apk', apk)
} catch { console.error('⚠ 安卓手机端没有打包（缺 JDK 17 / Android SDK？），这次只发布电脑端') }

// 先把本机装的更新掉（几十秒），再慢慢上传 GitHub，不用干等
console.log(`\n▶ 更新本地安装的 ${productName}`)
try {
  run(`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-local.ps1 -Setup "dist/Magpie-Setup-${version}.exe" -Version ${version}`)
} catch { console.error('⚠ 本地更新失败，继续发布到 GitHub（可稍后手动运行 scripts/install-local.ps1）') }

console.log(`\n▶ 推送代码和 ${tag}`)
run('git push origin HEAD')
run(`git push origin ${tag}`)

let notes
if (notesFile) notes = readFileSync(notesFile, 'utf8')
else {
  const prev = out(`git tag -l "v*" --sort=-v:refname`).split('\n').find(t => t && t !== tag)
  const log = out(`git log ${prev ? prev + '..' : ''}${tag} --format="- %s"`).split('\n').filter(l => !/^- v\d/.test(l))
  notes = `${log.join('\n') || '- 改进与修复'}\n\n已安装的会自动更新；首次安装请下载下方的 **Magpie-Setup-${version}.exe**，Mac 请下载 **Magpie-${version}-mac.dmg**（稍后自动补传）。`
}
writeFileSync('dist/notes.md', notes)

console.log(`\n▶ 上传到 GitHub Releases`)
const files = [`Magpie-Setup-${version}.exe`, `Magpie-Setup-${version}.exe.blockmap`, `Magpie-${version}-portable.exe`, 'latest.yml']
  .map(f => `"dist/${f}"`)
if (apk) files.push(`"${apk}"`)
run(`gh release create ${tag} ${files.join(' ')} --title "${productName} ${version}" --notes-file dist/notes.md`)

console.log(`\n✔ 已发布 ${tag}：` + out(`gh release view ${tag} --json url -q .url`))
console.log('  Mac 安装包正在 GitHub Actions 上打包，完成后会自动传到这个 Release：gh run list --workflow mac.yml')
