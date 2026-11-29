import { test, expect, spyOn } from 'bun:test'
import { fetchLinkTitle, validateRedirectTarget } from '../../src/main/fetch-title'

test('a pasted web link gets its title from the HTML response when available', async () => {
  const cases = [
    ['<title lang="en">\n  A &amp; B &#8212; C  </title>', 'A & B — C'],
    ['<meta property="og:title" content="OG Title">', 'OG Title'],
    ['<p>no title</p>', null],
    ['<title></title>', null],
    ['<title>&#xFFFFFFFF; ok &#4294967295;</title>', '� ok �'],
    ['<title>' + 'x'.repeat(300) + '</title>', 'x'.repeat(200)],
  ] as const
  // Substitute the remote response. The real link-title reader still validates the URL,
  // checks the response type and extracts the title. No request leaves the test.
  const request = spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Unexpected fetch') })
  try {
    for (const [html, title] of cases) {
      request.mockResolvedValueOnce(new Response(html, { headers: { 'content-type': 'text/html' } }))
      expect(await fetchLinkTitle('https://example.org/essay')).toBe(title)
    }
    expect(request).toHaveBeenCalledTimes(cases.length)
  } finally {
    request.mockRestore()
  }
})

test('fetchLinkTitle rejects non-http(s) schemes without throwing', async () => {
  expect(await fetchLinkTitle('file:///etc/passwd')).toBeNull()
  expect(await fetchLinkTitle('not a url')).toBeNull()
})

test('fetchLinkTitle refuses loopback, private, link-local, and .local hosts', async () => {
  for (const url of [
    'http://localhost/x', 'http://127.0.0.1:8080/', 'http://10.0.0.5/', 'http://192.168.1.1/',
    'http://172.16.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://printer.local/'
  ]) {
    expect(await fetchLinkTitle(url)).toBeNull()
  }
})

test('redirect targets are re-validated per hop', () => {
  const base = new URL('https://example.com/a')
  expect(validateRedirectTarget('https://ok.example.org/b', base)!.hostname).toBe('ok.example.org')
  expect(validateRedirectTarget('/relative', base)!.pathname).toBe('/relative')
  expect(validateRedirectTarget('http://169.254.169.254/latest', base)).toBeNull()
  expect(validateRedirectTarget('//127.0.0.1/x', base)).toBeNull()
  expect(validateRedirectTarget('ftp://x.io/', base)).toBeNull()
  expect(validateRedirectTarget('%%%not-a-url', base)).toBeNull()
})
