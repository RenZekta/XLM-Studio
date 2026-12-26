export function loginPage(account: string, computer: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>XLM Studio: sign in</title>
<style>
:root{--bg:#f5f5f5;--card:#fff;--text:#111;--muted:#666;--line:#ddd;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--card:#1e1e21;--text:#eee;--muted:#9a9aa0;--line:#333}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}
form{width:min(340px,86vw);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 18px;color:var(--muted);font-size:13px}
input,button{box-sizing:border-box;width:100%;font:inherit;border-radius:8px;padding:10px 12px}
input{border:1px solid var(--line);background:transparent;color:inherit;margin-bottom:12px}
button{border:0;background:var(--text);color:var(--card);cursor:pointer;font-weight:600}
#msg{min-height:20px;margin:12px 0 0;color:#d33}
</style></head><body>
<form id="f">
<h1>XLM Studio</h1>
<p>Enter the password of the account <b>${esc(account)}</b> on <b>${esc(computer)}</b>. This device stays signed in.</p>
<input id="p" type="password" autocomplete="current-password" aria-label="Password" placeholder="Password" required autofocus>
<button id="b">Sign in</button>
<p id="msg" role="alert"></p>
</form>
<script>
const f=document.getElementById('f'),p=document.getElementById('p'),b=document.getElementById('b'),m=document.getElementById('msg')
f.addEventListener('submit',async e=>{e.preventDefault();b.disabled=true;m.textContent=''
try{const r=await fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:p.value})})
if(r.ok){location.replace('/');return}m.textContent=(await r.json()).error;p.select()}
catch{m.textContent='XLM Studio did not answer.'}
b.disabled=false})
</script></body></html>`
}
