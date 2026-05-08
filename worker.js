// Cloudflare Worker – IPTV Stream Proxy
// Accepts a ?url= parameter pointing to any remote .m3u8 playlist,
// rewrites all segment URLs to go through this worker, and serves the modified playlist.
// Also proxies .ts segments with correct Range support.

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ----- Simple landing page / usage -----
    if (path === '/' || path === '/usage') {
      const html = `<!DOCTYPE html>
<html>
<head><title>IPTV Proxy Worker</title></head>
<body>
<h1>IPTV Stream Proxy</h1>
<p>Use the following pattern:</p>
<code>${url.origin}/proxy/playlist.m3u8?url=ENCODED_STREAM_URL</code>
<p>Example:</p>
<code>${url.origin}/proxy/playlist.m3u8?url=https%3A%2F%2Fexample.com%2Fstream.m3u8</code>
</body>
</html>`;
      return new Response(html, {
        headers: { 'Content-Type': 'text/html' }
      });
    }

    // ----- Health check -----
    if (path === '/health') {
      return new Response('OK', { status: 200 });
    }

    // ----- Proxy a playlist (.m3u8) -----
    if (path === '/proxy/playlist.m3u8') {
      const targetUrl = url.searchParams.get('url');
      if (!targetUrl) {
        return new Response('Missing ?url= parameter', { status: 400 });
      }

      try {
        // Fetch the remote playlist
        const resp = await fetch(targetUrl);
        if (!resp.ok) {
          return new Response(`Failed to fetch playlist: ${resp.status}`, { status: 502 });
        }

        let playlist = await resp.text();
        // Determine base URL for resolving relative paths
        const baseUrl = targetUrl.substring(0, targetUrl.lastIndexOf('/') + 1);

        // Rewrite each segment URL to go through our proxy
        const lines = playlist.split('\n');
        const proxiedLines = lines.map(line => {
          // Keep comments and empty lines
          if (!line || line.startsWith('#')) return line;
          // If line is a segment (.ts) or a nested .m3u8 (variants)
          if (line.endsWith('.ts') || line.includes('.ts?') || line.endsWith('.m3u8')) {
            let absoluteUrl = line;
            if (!line.startsWith('http')) {
              absoluteUrl = baseUrl + line;
            }
            const encoded = encodeURIComponent(absoluteUrl);
            // Rewrite to our segment endpoint on the same worker
            return `${url.origin}/proxy/segment?url=${encoded}`;
          }
          return line;
        });

        const modifiedPlaylist = proxiedLines.join('\n');
        return new Response(modifiedPlaylist, {
          headers: {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'public, max-age=5',
            'Access-Control-Allow-Origin': '*',
          },
        });
      } catch (err) {
        console.error('Playlist error:', err);
        return new Response('Internal server error', { status: 500 });
      }
    }

    // ----- Proxy a segment (.ts or other media) -----
    if (path === '/proxy/segment') {
      const targetUrl = url.searchParams.get('url');
      if (!targetUrl) {
        return new Response('Missing ?url= parameter', { status: 400 });
      }

      // Forward the original request headers (especially Range for seeking)
      const headers = new Headers();
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        headers.set('Range', rangeHeader);
      }

      try {
        const segmentResp = await fetch(targetUrl, { headers });
        if (!segmentResp.ok) {
          return new Response(`Failed to fetch segment: ${segmentResp.status}`, { status: 502 });
        }

        // Prepare response headers
        const responseHeaders = new Headers();
        responseHeaders.set('Content-Type', segmentResp.headers.get('content-type') || 'video/MP2T');
        responseHeaders.set('Access-Control-Allow-Origin', '*');
        responseHeaders.set('Cache-Control', 'public, max-age=31536000'); // 1 year
        responseHeaders.set('Accept-Ranges', 'bytes');

        const contentRange = segmentResp.headers.get('content-range');
        if (contentRange) responseHeaders.set('Content-Range', contentRange);
        const contentLength = segmentResp.headers.get('content-length');
        if (contentLength) responseHeaders.set('Content-Length', contentLength);

        // Return the segment with appropriate status (206 for partial content)
        return new Response(segmentResp.body, {
          status: segmentResp.status,
          headers: responseHeaders,
        });
      } catch (err) {
        console.error('Segment error:', err);
        return new Response('Failed to fetch segment', { status: 500 });
      }
    }

    // ----- 404 for anything else -----
    return new Response('Not Found', { status: 404 });
  },
};
