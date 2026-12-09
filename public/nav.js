// The bar across the top of every page (not the TV screen): Home is always one tap away.
const LINKS = [
  ['/home', 'Home'],
  ['/remote', 'Remote'],
  ['/remote#ondemand', 'On Demand'],
  ['/status', 'Behind the Scenes'],
  ['/settings', 'Settings'],
  ['/', 'Watch here'],
];
const here = location.pathname + (location.pathname === '/remote' && location.hash === '#ondemand' ? '#ondemand' : '');
const style = document.createElement('style');
style.textContent = `
.re-nav{position:sticky;top:0;z-index:20;background:rgba(11,11,11,.96);border-bottom:1px solid #2a2724;backdrop-filter:blur(6px)}
.re-nav div{max-width:1100px;margin:0 auto;padding:0 16px;display:flex;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:none}
.re-nav div::-webkit-scrollbar{display:none}
.re-nav .brand{display:flex;align-items:center;gap:8px;margin-right:12px;color:#F2EEE6;text-decoration:none;font:700 15px Jost,system-ui,sans-serif;white-space:nowrap}
.re-nav .brand img{width:26px;height:26px}
.re-nav a.l{color:#bdb6ab;text-decoration:none;font:400 15px Jost,system-ui,sans-serif;padding:14px 10px;white-space:nowrap;border-bottom:2px solid transparent}
.re-nav a.l:hover{color:#F2EEE6}
.re-nav a.l.on{color:#F2EEE6;border-bottom-color:#FF6A1A}
img[src*="/api/icons/"]{object-fit:contain}
@media (max-width:700px){.re-nav div{-webkit-mask-image:linear-gradient(90deg,#000 85%,transparent);mask-image:linear-gradient(90deg,#000 85%,transparent);padding-right:40px}.re-nav .brand span{display:none}}`;
document.head.appendChild(style);
const nav = document.createElement('nav');
nav.className = 're-nav';
nav.setAttribute('aria-label', 'Rabbit Ears');
nav.innerHTML = `<div><a class="brand" href="/home"><img src="/icon.svg" alt=""><span>Rabbit Ears</span></a>${LINKS.map(
  ([href, label]) => `<a class="l${href === here ? ' on' : ''}" href="${href}"${href === here ? ' aria-current="page"' : ''}>${label}</a>`
).join('')}</div>`;
document.body.prepend(nav);
nav.querySelector('a.l.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
