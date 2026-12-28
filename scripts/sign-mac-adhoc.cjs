const { spawnSync } = require('child_process')
const path = require('path')

function runCodesign(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stdout || ''}${result.stderr || ''}`.trim()
    throw new Error(`codesign ${args.join(' ')} 失败（退出码 ${result.status}）：${detail}`)
  }
  return `${result.stdout || ''}${result.stderr || ''}`
}

/**
 * electron-builder 在 `identity: null` 时会完全跳过 macOS 签名，只留下 Electron
 * 原始二进制上的 linker-signed 签名。应用资源和 Info.plist 被修改后该签名无效，
 * 浏览器下载并附加 quarantine 属性时 Gatekeeper 会误报“应用已损坏”。
 *
 * 未配置开发者证书时，在 afterPack 阶段执行完整的 ad-hoc 签名并立即做严格校验；
 * 这样应用包具备有效的资源封印，Gatekeeper 至少会走正常的“未公证应用”提示，
 * 用户可在“系统设置 → 隐私与安全性”中明确允许运行。
 */
async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  if (process.env.CSC_LINK || process.env.CSC_NAME) {
    console.log('[shelflux] 检测到开发者证书环境变量，跳过 ad-hoc 签名，交由 electron-builder 正式签名')
    return
  }

  const productName = context.packager.appInfo.productFilename
  const appPath = path.join(context.appOutDir, `${productName}.app`)
  console.log(`[shelflux] 为 macOS 应用生成完整 ad-hoc 签名：${appPath}`)

  runCodesign(['--force', '--deep', '--sign', '-', '--timestamp=none', appPath])
  runCodesign(['--verify', '--deep', '--strict', '--verbose=4', appPath])

  const details = runCodesign(['-dv', '--verbose=4', appPath])
  if (details.includes('Info.plist=not bound') || details.includes('Sealed Resources=none') || !details.includes('Sealed Resources version=')) {
    throw new Error(`macOS 应用签名不完整：\n${details}`)
  }
  console.log('[shelflux] macOS ad-hoc 签名严格校验通过')
}

module.exports = { afterPack, runCodesign }
