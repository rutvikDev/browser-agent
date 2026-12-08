import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const demos = {
  '/product': ['Product Portal', 'Create a listing for the internal product catalog.', [
    '<label>Product title<input name="product_title" maxlength="90" required></label>',
    '<label>Description<textarea name="description" rows="4" required></textarea></label>',
    '<label>Category<select name="category" required><option value="">Select a category</option><option value="supply">Supplies</option><option value="hardware">Hardware</option></select></label>',
    '<label>Listing date<input type="date" name="date"></label>',
    '<label class="choice"><input type="checkbox" name="featured">Featured</label>',
    '<label>Product image<input type="file" name="image" accept="image/*" required></label>',
    '<label>Product video<input type="file" name="video" accept="video/*"></label>',
  ]],
  '/inventory': ['Inventory Management', 'Record availability, quantity, and location.', [
    '<label>Item name<input name="itemName" required></label>',
    '<label>Stock quantity<input type="number" name="quantity" min="1" max="5000" required></label>',
    '<label>Location<input name="location" required></label>',
    '<fieldset><legend>Availability</legend><label class="choice"><input type="radio" name="availability" value="stock" required>In stock</label><label class="choice"><input type="radio" name="availability" value="order">Order only</label></fieldset>',
    '<label>Notes<textarea name="remarks" rows="4"></textarea></label>',
    '<label>Batch identifier<input name="batch" pattern="[A-Z]{2}-[0-9]{3}" aria-describedby="batch-hint" required></label><small id="batch-hint">Format AA-123</small>',
  ]],
  '/registration': ['Event Registration', 'Register an attendee for a team event.', [
    '<label>Attendee name<input name="participant" required></label>',
    '<label>Event date<input type="date" name="eventDate" required></label>',
    '<label>Start time<input type="time" name="startTime" required></label>',
    '<label>Venue<input name="venue" required></label>',
    '<fieldset><legend>Attendance</legend><label class="choice"><input type="radio" name="attendance" value="office" required>In person</label><label class="choice"><input type="radio" name="attendance" value="remote">Online</label></fieldset>',
    '<label>Badge color<input type="color" name="color"></label>',
    '<label class="choice"><input type="checkbox" name="consent" required>I confirm the registration details.</label>',
  ]],
};

const profileForms = {
  '/casting-profile': ['Casting Profile', 'casting-profile.html'],
  '/performer-intake': ['Performer Intake', 'performer-intake.html'],
};
const links = [...Object.entries(demos), ...Object.entries(profileForms)]
  .map(([path, [title]]) => '<a href="' + path + '">' + title + '</a>').join('');
const staticRoutes = new Map([
  ...Object.entries(profileForms).map(([path, [, file]]) => [path, ['text/html', file]]),
  ['/form.js', ['text/javascript', 'form.js']],
  ['/profile.css', ['text/css', 'profile.css']],
].map(([path, [type, file]]) => [path, [type, readFileSync(new URL(`./forms/${file}`, import.meta.url))]]));
const pageHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob:; form-action 'none'",
};
const styles = [
  '*{box-sizing:border-box}body{margin:0;background:#f3f5fa;color:#1c253e;font:16px/1.5 system-ui,sans-serif}main{max-width:640px;margin:auto;padding:30px 18px}',
  'nav{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:22px;font-size:.875rem}a{color:#4738bd}h1{margin-bottom:2px}p{margin-top:5px;color:#58657e}',
  'form{background:#fff;border:1px solid #dce2ef;border-radius:14px;padding:22px;display:grid;gap:8px}label,legend{font-weight:600}label:not(.choice){margin-top:8px}',
  'label:not(.choice){display:grid;gap:4px}input,select,textarea{font:inherit;padding:7px 9px;border:1px solid #bac4dc;border-radius:7px;min-width:0}input[type=color]{padding:2px;height:36px}',
  'fieldset{border:1px solid #dce2ef;border-radius:7px;margin:8px 0}.choice{display:flex;gap:7px;align-items:center;margin:5px 0}button{justify-self:start;background:#5145d6;color:#fff;border:0;border-radius:7px;padding:10px 15px;font:inherit;cursor:pointer;margin-top:9px}',
  '#result{margin-top:14px;background:#dff6ec;padding:10px;border-radius:7px;color:#155c46}#result:empty{display:none}',
].join('');

const accounts = new Map([['demo-alex', 'alex-demo'], ['demo-sam', 'sam-demo']]);
const sessions = new Map();
const protectedPath = '/account/casting-profile';
const loginPath = '/account/login';
const loginHtml = (failed = false) => '<!doctype html><html lang="en"><meta charset="utf-8"><title>Casting demo sign-in</title>' +
  '<link rel="stylesheet" href="/profile.css"><main><h1>Casting demo sign-in</h1>' +
  '<p>Demo accounts: demo-alex / alex-demo or demo-sam / sam-demo.</p>' +
  (failed ? '<p role="alert">Invalid demo username or password.</p>' : '') +
  '<form method="post" action="/account/login"><label>Username<input name="username" autocomplete="username" required></label>' +
  '<label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form></main></html>';

const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const token = /(?:^|;\s*)casting_session=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1];
  if (path === loginPath || path === '/account/logout') {
    const headers = { ...pageHeaders, 'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'self'", 'Content-Type': 'text/html; charset=utf-8' };
    if (request.method === 'GET' && path === loginPath) return response.writeHead(200, headers).end(loginHtml());
    if (request.method !== 'POST') return response.writeHead(405).end();
    if (path.endsWith('/logout')) {
      sessions.delete(token);
      return response.writeHead(303, { Location: loginPath, 'Set-Cookie': 'casting_session=; Path=/account; Max-Age=0; HttpOnly; SameSite=Lax' }).end();
    }
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 4096) return response.writeHead(413).end();
    }
    const fields = new URLSearchParams(body);
    const user = fields.get('username');
    if (!accounts.has(user) || accounts.get(user) !== fields.get('password')) return response.writeHead(401, headers).end(loginHtml(true));
    sessions.delete(token);
    const session = randomUUID();
    sessions.set(session, user);
    return response.writeHead(303, { Location: protectedPath, 'Set-Cookie': 'casting_session=' + session + '; Path=/account; HttpOnly; SameSite=Lax' }).end();
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
    return;
  }
  if (path === protectedPath) {
    const user = sessions.get(token);
    if (!user) return response.writeHead(302, { ...pageHeaders, Location: loginPath }).end();
    const html = staticRoutes.get('/casting-profile')[1].toString()
      .replaceAll('./profile.css', '/profile.css').replaceAll('./form.js', '/form.js').replaceAll('./performer-intake', '/performer-intake')
      .replace('<header>', '<header><p>Signed in as ' + user + '</p><form method="post" action="/account/logout"><button>Sign out</button></form>')
      .replace('data-profile-demo>', 'data-profile-demo data-account="' + user + '">');
    return response.writeHead(200, { ...pageHeaders,
      'Content-Security-Policy': pageHeaders['Content-Security-Policy'].replace("form-action 'none'", "form-action 'self'"),
      'Content-Type': 'text/html; charset=utf-8' }).end(html);
  }
  const demo = Object.hasOwn(demos, path) ? demos[path] : undefined;
  const asset = staticRoutes.get(path);
  if (asset) {
    const [type, content] = asset;
    response.writeHead(200, { ...pageHeaders, 'Content-Type': `${type}; charset=utf-8` }).end(content);
    return;
  }
  if (!demo && path !== '/') {
    response.writeHead(404).end('Page not found');
    return;
  }
  const [title, description, fields] = demo ?? ['Local Demo Forms', 'Open a form or start a workflow using the demo records in the extension.', []];
  response.writeHead(200, {
    ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8',
  });
  response.end([
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>' + title + '</title><style>' + styles + '</style>',
    '<main><nav aria-label="Demo forms">' + links + '</nav><h1>' + title + '</h1><p>' + description + '</p>',
    demo ? '<form>' + fields.join('') + '<button type="submit">Submit demo</button></form><div id="result" role="status"></div><script src="/form.js"></script>' : '',
    '</main></html>',
  ].join(''));
});

server.listen(Number(process.env.DEMO_PORT ?? 4173), '127.0.0.1', () => console.log('Local demo forms available at http://127.0.0.1:' + server.address().port));
