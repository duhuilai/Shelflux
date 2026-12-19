// CLI 兜底桩：记录调用，便于断言分派逻辑
const calls = []
async function cliList() { return [] }
async function cliDownload(server, remote, local, overwrite = false) {
  calls.push(['download', remote, local, overwrite])
}
async function cliUpload(server, local, remote, overwrite = false) {
  calls.push(['upload', local, remote, overwrite])
}
async function cliIsDir(server, remote) { calls.push(['isdir', remote]); return cliIsDir.__result }
cliIsDir.__result = true
async function cliDownloadDir(server, remote, local, overwrite = false) {
  calls.push(['downloaddir', remote, local, overwrite])
}
async function cliUploadDir(server, local, remote, overwrite = false) {
  calls.push(['uploaddir', local, remote, overwrite])
}
module.exports = { cliList, cliDownload, cliUpload, cliIsDir, cliDownloadDir, cliUploadDir, __calls: calls }
