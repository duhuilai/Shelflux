// CLI 兜底桩：记录调用，便于断言分派逻辑
const calls = []
async function cliList() { return [] }
async function cliDownload(server, remote, local) { calls.push(['download', remote, local]) }
async function cliUpload(server, local, remote) { calls.push(['upload', local, remote]) }
async function cliIsDir(server, remote) { calls.push(['isdir', remote]); return cliIsDir.__result }
cliIsDir.__result = true
async function cliDownloadDir(server, remote, local) { calls.push(['downloaddir', remote, local]) }
async function cliUploadDir(server, local, remote) { calls.push(['uploaddir', local, remote]) }
module.exports = { cliList, cliDownload, cliUpload, cliIsDir, cliDownloadDir, cliUploadDir, __calls: calls }
