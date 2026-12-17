const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const http = require('http')
const {
  joinLaunchUrl,
  issueDesignerTicket,
  getAppCapabilities
} = require('../src/designer-sso-service')

async function withUpstream(handler, run) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    await run(baseUrl)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

function verifySignatureToken(token, appSecret, expectedReportId) {
  const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((token.length + 3) % 4)
  const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
  const content = [
    payload.appId,
    payload.account,
    payload.userName,
    payload.reportId || '',
    String(payload.expireAt)
  ].join('|')
  const expectedHmac = crypto.createHmac('sha256', appSecret).update(content, 'utf8').digest('hex')
  assert.equal(payload.signature, expectedHmac)
  assert.equal(payload.reportId || '', expectedReportId)
  return payload
}

test('joinLaunchUrl supports root URL, subpath prefix, and absolute launchPath', () => {
  assert.equal(
    joinLaunchUrl('http://localhost:9090/', '/app-launch?ticket=st_1'),
    'http://localhost:9090/app-launch?ticket=st_1'
  )
  assert.equal(
    joinLaunchUrl('https://host.example.com/sight/', '/app-launch?ticket=st_2'),
    'https://host.example.com/sight/app-launch?ticket=st_2'
  )
  assert.equal(
    joinLaunchUrl('http://localhost:9090', 'https://other.example.com/app-launch?ticket=st_3'),
    'https://other.example.com/app-launch?ticket=st_3'
  )
})

test('issueDesignerTicket signs request and builds launchUrl for report and management targets', async () => {
  const seen = []
  await withUpstream(
    (request, response) => {
      let raw = ''
      request.on('data', (chunk) => (raw += chunk))
      request.on('end', () => {
        const body = JSON.parse(raw)
        seen.push({ url: request.url, body })
        sendJson(response, 200, {
          code: 0,
          data: {
            ticket: 'st_abc',
            launchPath: '/app-launch?ticket=st_abc',
            expiresInSeconds: 30
          }
        })
      })
    },
    async (baseUrl) => {
      const reportRes = await issueDesignerTicket({
        baseUrl: `${baseUrl}/sight`,
        appId: 'erp-system',
        appSecret: 'test-secret',
        account: 'u1001',
        userName: 'Alice',
        reportId: 'rpt_1',
        stagedToken: 'stg_9',
        expireAt: 1700000000
      })
      assert.equal(reportRes.ticket, 'st_abc')
      assert.equal(reportRes.launchUrl, `${baseUrl}/sight/app-launch?ticket=st_abc`)
      assert.equal(reportRes.target, '/report-design/rpt_1')
      assert.equal(reportRes.stagedToken, 'stg_9')
      assert.equal(reportRes.expiresInSeconds, 30)

      const manageRes = await issueDesignerTicket({
        baseUrl,
        appId: 'erp-system',
        appSecret: 'test-secret',
        account: 'u1001',
        userName: 'Alice',
        reportId: '',
        expireAt: 1700000000
      })
      assert.equal(manageRes.target, '/report-management')
      assert.equal(manageRes.launchUrl, `${baseUrl}/app-launch?ticket=st_abc`)
    }
  )

  assert.equal(seen[0].url, '/sight/api/embed/app/designer-ticket')
  verifySignatureToken(seen[0].body.signature, 'test-secret', 'rpt_1')
  assert.equal(seen[0].body.stagedToken, 'stg_9')

  assert.equal(seen[1].url, '/api/embed/app/designer-ticket')
  verifySignatureToken(seen[1].body.signature, 'test-secret', '')
  assert.equal('reportId' in seen[1].body, false)
})

test('getAppCapabilities signs with empty reportId and returns capabilities', async () => {
  let requestUrl = ''
  await withUpstream(
    (request, response) => {
      requestUrl = request.url
      sendJson(response, 200, {
        code: 0,
        data: {
          trusted: true,
          appId: 'erp-system',
          managedDirs: [{ id: 'd1', name: '财务目录' }],
          capabilities: { designerSso: true, templateManage: true, sqlDataset: false }
        }
      })
    },
    async (baseUrl) => {
      const caps = await getAppCapabilities({
        baseUrl,
        appId: 'erp-system',
        appSecret: 'test-secret',
        account: 'u1001',
        userName: 'Alice',
        expireAt: 1700000000
      })
      assert.equal(caps.capabilities.designerSso, true)
      assert.equal(caps.managedDirs[0].name, '财务目录')
    }
  )

  const parsed = new URL(requestUrl, 'http://127.0.0.1')
  assert.equal(parsed.pathname, '/api/embed/app/capabilities')
  verifySignatureToken(parsed.searchParams.get('_s'), 'test-secret', '')
})

test('preserves 403 upstream rejection and turns non-JSON / timeout / unreachable into 502 / 504', async () => {
  await withUpstream(
    (_request, response) =>
      sendJson(response, 200, { code: 403, message: '无权在托管设计器中打开该报表' }),
    async (baseUrl) => {
      await assert.rejects(
        issueDesignerTicket({
          baseUrl,
          appId: 'erp-system',
          appSecret: 'test-secret',
          account: 'u1001',
          userName: 'Alice',
          reportId: 'rpt_forbidden',
          expireAt: 1700000000
        }),
        { statusCode: 403, message: '无权在托管设计器中打开该报表' }
      )
    }
  )

  await withUpstream(
    (_request, response) => {
      response.writeHead(502, { 'content-type': 'text/html' })
      response.end('<html><body>Bad Gateway</body></html>')
    },
    async (baseUrl) => {
      await assert.rejects(
        getAppCapabilities({
          baseUrl,
          appId: 'erp-system',
          appSecret: 'test-secret',
          account: 'u1001',
          userName: 'Alice',
          expireAt: 1700000000
        }),
        (error) => {
          assert.equal(error.statusCode, 502)
          assert.match(error.message, /非 JSON.*HTTP 502/)
          return true
        }
      )
    }
  )

  await withUpstream(
    () => {
      /* hang */
    },
    async (baseUrl) => {
      await assert.rejects(
        getAppCapabilities({
          baseUrl,
          appId: 'erp-system',
          appSecret: 'test-secret',
          account: 'u1001',
          userName: 'Alice',
          expireAt: 1700000000,
          timeoutMs: 200
        }),
        { statusCode: 504 }
      )
    }
  )

  await assert.rejects(
    getAppCapabilities({
      baseUrl: 'http://127.0.0.1:1',
      appId: 'erp-system',
      appSecret: 'test-secret',
      account: 'u1001',
      userName: 'Alice',
      expireAt: 1700000000
    }),
    (error) => {
      assert.equal(error.statusCode, 502)
      assert.match(error.message, /无法连接报表系统/)
      return true
    }
  )
})
