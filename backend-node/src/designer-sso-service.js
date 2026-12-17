const { buildSignatureToken } = require('./signature-service')
const { DEFAULT_TIMEOUT_MS, fetchUpstream, readUpstreamJson, upstreamError } = require('./upstream')

function joinLaunchUrl(baseUrl, launchPath) {
  if (!launchPath || typeof launchPath !== 'string') {
    throw upstreamError('上游未返回有效的 launchPath')
  }
  const trimmedPath = launchPath.trim()
  if (/^https?:\/\//i.test(trimmedPath)) {
    return trimmedPath
  }
  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '')
  const normalizedPath = trimmedPath.replace(/^\/+/, '')
  return `${normalizedBase}/${normalizedPath}`
}

async function parseUpstreamResponse(response, fallbackMessage) {
  const body = await readUpstreamJson(response)
  if (!body || typeof body !== 'object' || (body.code !== 0 && body.success !== true)) {
    const statusCode =
      response.status !== 200
        ? response.status
        : body?.code === 401
          ? 401
          : body?.code === 403
            ? 403
            : 422
    throw upstreamError(
      body?.message || body?.msg || `${fallbackMessage} (HTTP ${response.status})`,
      statusCode
    )
  }
  return body.data
}

/**
 * 为第三方信任应用签发一次性免登设计器启动票据（30 秒内单次有效）。
 *
 * @param {object} options
 * @param {string} options.baseUrl       Sight Report 服务地址
 * @param {string} options.appId         应用 ID
 * @param {string} options.appSecret     应用密钥（仅服务端使用）
 * @param {string} options.account       外部操作人账号
 * @param {string} options.userName      外部操作人显示名
 * @param {string} [options.reportId]    目标报表 ID；留空则进入应用托管范围的报表管理页
 * @param {string} [options.stagedToken] 可选外部数据集 token，进入设计器预览时自动预填 _dataIds
 * @param {number} options.expireAt      签名过期时间（Unix 秒）
 * @param {number} [options.timeoutMs]   上游请求超时时间（毫秒）
 */
async function issueDesignerTicket({
  baseUrl,
  appId,
  appSecret,
  account,
  userName,
  reportId = '',
  stagedToken = '',
  expireAt,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  const cleanReportId = typeof reportId === 'string' ? reportId.trim() : ''
  const cleanStagedToken = typeof stagedToken === 'string' ? stagedToken.trim() : ''

  const signatureToken = buildSignatureToken({
    appId,
    appSecret,
    account,
    userName,
    reportId: cleanReportId,
    expireAt
  })

  const payload = {
    signature: signatureToken,
    ...(cleanReportId ? { reportId: cleanReportId } : {}),
    ...(cleanStagedToken ? { stagedToken: cleanStagedToken } : {})
  }

  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '')
  const response = await fetchUpstream(
    `${normalizedBase}/api/embed/app/designer-ticket`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    timeoutMs
  )

  const data = await parseUpstreamResponse(response, '签发免登设计器票据失败')
  return {
    ticket: data.ticket,
    launchPath: data.launchPath,
    launchUrl: joinLaunchUrl(normalizedBase, data.launchPath),
    expiresInSeconds: data.expiresInSeconds,
    reportId: cleanReportId,
    target: cleanReportId ? `/report-design/${cleanReportId}` : '/report-management',
    stagedToken: cleanStagedToken
  }
}

/**
 * 查询当前第三方应用的托管目录与高级能力开关（如 designerSso / templateManage / sqlDataset）。
 */
async function getAppCapabilities({
  baseUrl,
  appId,
  appSecret,
  account,
  userName,
  expireAt,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  const signatureToken = buildSignatureToken({
    appId,
    appSecret,
    account,
    userName,
    reportId: '',
    expireAt
  })

  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '')
  const url = `${normalizedBase}/api/embed/app/capabilities?_s=${encodeURIComponent(signatureToken)}`
  const response = await fetchUpstream(url, {}, timeoutMs)
  return parseUpstreamResponse(response, '查询应用权限配置失败')
}

module.exports = {
  joinLaunchUrl,
  issueDesignerTicket,
  getAppCapabilities
}
