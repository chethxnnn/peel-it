const http = require('http');
const page = `<!doctype html><html><head><title>Acme Shop</title>
<style>:root{--bg:#fafafa;--fg:#111111}
@media (prefers-color-scheme: dark){:root{--bg:#0e0f12;--fg:#f1f2f4}}
body{font-family:system-ui;margin:24px;background:var(--bg);color:var(--fg)}
.btn:hover{background:#0050d6}.btn:focus-visible{box-shadow:0 0 0 3px rgba(10,102,255,.35)}
.btn{background:#0a66ff;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer}
.card{background:#fff;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.1);margin:8px 0}
h1{font-size:28px;font-weight:700;letter-spacing:-.02em} .muted{color:#666;font-size:13px}
nav a{margin-right:16px;color:#0a66ff;text-decoration:none}</style></head>
<body><nav><a href="/">Home</a><a href="/about">About</a></nav>
<h1>Acme Shop</h1>
<form id="sf"><input id="q" name="q" placeholder="Search products"><button class="btn" id="go">Search</button></form>
<ul id="results"></ul>
<div class="card"><b>Trail jacket</b><p class="muted">Waterproof</p><button class="btn add" data-sku="TJ-1">Add to cart</button></div>
<div id="cart">Cart (0)</div>
<iframe src="http://127.0.0.1:8766/widget" width="300" height="60"></iframe>
<script>
let token = null;
fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({user:'demo'})}).then(r=>r.json()).then(j=>{token=j.accessToken;});
document.getElementById('sf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = document.getElementById('q').value;
  const r = await fetch('/api/search?q=' + encodeURIComponent(q), {headers:{authorization:'Bearer '+token}});
  const j = await r.json();
  document.getElementById('results').innerHTML = j.items.map(i => '<li>' + i.name + ' - $' + (i.price/100).toFixed(2) + '</li>').join('');
});
document.querySelector('.add').addEventListener('click', async (e) => {
  const r = await fetch('/api/cart', {method:'POST', headers:{'content-type':'application/json', authorization:'Bearer '+token}, body: JSON.stringify({sku: e.target.dataset.sku, qty: 1})});
  const data = await r.json();
  document.getElementById('cart').textContent = 'Cart (' + data.cart.items.length + ')';
});
setInterval(() => fetch('/api/ping'), 1500);
fetch('/graphql',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:'query GetBanner { banner { title } }'})});
console.warn('Deprecated config: theme v1');
</script></body></html>`;
const json = (res, code, obj) => { res.writeHead(code, {'content-type':'application/json'}); res.end(JSON.stringify(obj)); };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/') { res.writeHead(200, {'content-type':'text/html','set-cookie':'sid=abc123; Path=/'}); return res.end(page); }
  if (u.pathname === '/about') { res.writeHead(200, {'content-type':'text/html'}); return res.end(page.replace('<h1>Acme Shop</h1>', '<h1>About Acme</h1><p class="muted" style="margin:32px 0">Since 2009.</p>')); }
  if (u.pathname === '/odata') { res.writeHead(200, {'content-type':'text/html'}); return res.end(`<!doctype html><html><body><h1>Orders</h1>
<table><thead><tr><th>Order No.</th><th>Status</th><th>Plant</th></tr></thead><tbody id="rows"></tbody></table>
<label for="rm">Delivery note</label><input id="rm" placeholder="Note">
<button type="button" id="save-btn-${Date.now()}" onclick="save()">Save</button>
<script>
fetch('/sap/opu/odata/sap/ZDEMO_SRV/OrderSet?$format=json').then(r=>r.json()).then(j=>{document.getElementById('rows').innerHTML=j.d.results.map(o=>'<tr><td>'+o.OrderId+'</td><td>'+o.Status+'</td><td>'+o.Plant+'</td></tr>').join('');});
function save(){fetch("/sap/opu/odata/sap/ZDEMO_SRV/OrderSet('ORD-0001')",{method:'POST',headers:{'x-http-method':'MERGE','content-type':'application/json'},body:JSON.stringify({Remark:document.getElementById('rm').value})});}
</script></body></html>`); }
  if (u.pathname === '/sap/opu/odata/sap/ZDEMO_SRV/$metadata') { res.writeHead(200, {'content-type':'application/xml'}); return res.end('<edmx:Edmx><Schema Namespace="ZDEMO"><EntityType Name="Order"><Key><PropertyRef Name="OrderId"/></Key><Property Name="OrderId" Type="Edm.String" sap:label="Order Number"/><Property Name="Status" Type="Edm.String" sap:label="Order Status"/><Property Name="Plant" Type="Edm.String" sap:label="Plant"/><Property Name="Remark" Type="Edm.String" sap:label="Remark"/><Property Name="Internal" Type="Edm.String"/></EntityType></Schema></edmx:Edmx>'); }
  if (u.pathname === '/sap/opu/odata/sap/ZDEMO_SRV/OrderSet') return json(res, 200, { d: { results: [ { __metadata: { type: 'ZDEMO.Order' }, OrderId: 'ORD-0001', Status: 'Open', Plant: 'PL01', Remark: '', Internal: 'zz' }, { __metadata: { type: 'ZDEMO.Order' }, OrderId: 'ORD-0002', Status: 'Shipped', Plant: 'PL02', Remark: '', Internal: 'yy' } ] } });
  if (u.pathname.startsWith("/sap/opu/odata/sap/ZDEMO_SRV/OrderSet(")) { res.writeHead(204); return res.end(); }
  if (u.pathname === '/api/login') return json(res, 200, { accessToken: 'eyJhbGciOiJIUzI1NiJ9.eyJ1IjoiZGVtbyJ9.sig123456789', user: { id: 42 } });
  if (u.pathname === '/api/search') return json(res, 200, { items: [{ id: 1, name: 'Blue running shoes', price: 12900 }, { id: 2, name: 'Blue cap', price: 1900 }] });
  if (u.pathname === '/api/cart') { let b=''; req.on('data',d=>b+=d); req.on('end',()=>json(res, 500, { error: 'Inventory service timeout' })); return; }
  if (u.pathname === '/api/ping') return json(res, 200, { ok: true, t: Date.now() });
  if (u.pathname === '/graphql') return json(res, 200, { data: { banner: { title: 'Winter sale' } } });
  res.writeHead(404); res.end('nope');
}).listen(8765);
http.createServer((req, res) => {
  if (req.url === '/widget') { res.writeHead(200,{'content-type':'text/html'}); return res.end('<p>widget</p><script>fetch("/w/config").then(r=>r.json()).then(j=>document.body.append(j.label))</script>'); }
  if (req.url === '/w/config') { res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*'}); return res.end('{"label":"Live chat ready"}'); }
  res.writeHead(404); res.end();
}).listen(8766);
