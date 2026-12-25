'use strict';
// Share-link corpus for the JS-parser vs. Mihomo-converter comparison.
// Synthetic credentials and documentation addresses only.
const b64=s=>Buffer.from(s).toString('base64');
const uuid='11111111-2222-4333-8444-555555555555';
const vmess=(o)=>'vmess://'+b64(JSON.stringify({v:'2',ps:'vm',add:'8.8.8.8',port:'443',id:uuid,aid:'0',scy:'auto',net:'tcp',type:'none',host:'',path:'',tls:'',...o}));
module.exports=[
 // VLESS
 ['vless reality vision','vless://'+uuid+'@203.0.113.7:443?security=reality&sni=example.invalid&fp=chrome&pbk=public&sid=01&flow=xtls-rprx-vision#US'],
 ['vless reality mlkem','vless://'+uuid+'@203.0.113.7:443?security=reality&sni=r.example.com&pbk=k&sid=01&support-x25519mlkem768=true#mlkem'],
 ['vless ws tls ed','vless://'+uuid+'@8.8.8.8:443?type=ws&security=tls&ed=2048&eh=Sec-WebSocket-Protocol#ed'],
 ['vless ws tls path host','vless://'+uuid+'@8.8.8.8:443?type=ws&security=tls&sni=w.example.com&path=%2Fws&host=w.example.com#ws'],
 ['vless grpc tls','vless://'+uuid+'@8.8.8.8:443?type=grpc&security=tls&serviceName=service#vg'],
 ['vless httpupgrade','vless://'+uuid+'@8.8.8.8:443?type=httpupgrade&security=tls&sni=h.example.com&path=%2Fup&host=h.example.com#upgrade'],
 ['vless xhttp reality','vless://'+uuid+'@8.8.8.8:443?type=xhttp&security=reality&pbk=k&sid=01&sni=r.example.com&path=%2Fx&mode=auto&spx=%2F#xhttp'],
 ['vless xhttp download elsewhere','vless://'+uuid+'@8.8.8.8:443?type=xhttp&security=tls&sni=x.example.com&path=%2Fx&extra='+encodeURIComponent(JSON.stringify({downloadSettings:{address:'9.9.9.9',port:443,network:'xhttp',security:'tls'}}))+'#xdl'],
 ['vless h2 tls','vless://'+uuid+'@8.8.8.8:443?type=h2&security=tls&sni=h.example.com&path=%2Fh&host=h.example.com#h2'],
 ['vless tcp plaintext','vless://'+uuid+'@8.8.8.8:80?type=tcp&security=none#plain'],
 ['vless tls insecure','vless://'+uuid+'@8.8.8.8:443?security=tls&sni=i.example.com&allowInsecure=1#insecure'],
 ['vless tls alpn fp','vless://'+uuid+'@8.8.8.8:443?security=tls&sni=a.example.com&alpn=h2%2Chttp%2F1.1&fp=firefox#alpn'],
 ['vless tls ech','vless://'+uuid+'@8.8.8.8:443?security=tls&sni=e.example.com&ech=AEX%2BDQBB#ech'],
 ['vless headerType http','vless://'+uuid+'@8.8.8.8:80?type=tcp&headerType=http&host=x.example.com#hdr'],
 // Trojan
 ['trojan sni','trojan://p@8.8.8.8:443?sni=t.example.com#trojan'],
 ['trojan peer','trojan://p@8.8.8.8:443?peer=t.example.com#peer'],
 ['trojan ws','trojan://fixture-password@8.8.8.8:443?type=ws&sni=node.example.com&path=%2Fws#Trojan'],
 ['trojan grpc','trojan://fixture@8.8.8.8:443?type=grpc&serviceName=service#tg'],
 ['trojan insecure','trojan://p@8.8.8.8:443?sni=t.example.com&allowInsecure=1#ti'],
 ['trojan security none','trojan://p@8.8.8.8:443?security=none#tn'],
 // Shadowsocks
 ['ss 2022 plain userinfo','ss://2022-blake3-aes-256-gcm:fixture-key@203.0.113.9:31561#SS2022'],
 ['ss sip002 base64 userinfo','ss://'+b64('aes-256-gcm:secretpassword')+'@203.0.113.11:8388#SS'],
 ['ss legacy whole base64','ss://'+b64('aes-128-gcm:fixture-password@203.0.113.9:443')+'#SS'],
 ['ss obfs plugin','ss://'+b64('aes-256-gcm:pw')+'@203.0.113.11:8388/?plugin='+encodeURIComponent('obfs-local;obfs=http;obfs-host=o.example.com')+'#obfs'],
 ['ss v2ray-plugin tls','ss://'+b64('aes-256-gcm:pw')+'@203.0.113.11:443/?plugin='+encodeURIComponent('v2ray-plugin;tls;host=v.example.com;path=/ws')+'#v2p'],
 ['ss shadow-tls','ss://'+b64('aes-256-gcm:pw')+'@203.0.113.11:443/?plugin='+encodeURIComponent('shadow-tls;host=s.example.com;password=stpw;version=3')+'#stls'],
 ['ss kcptun','ss://'+b64('aes-256-gcm:pw')+'@203.0.113.11:443/?plugin='+encodeURIComponent('kcptun;key=k')+'#kcp'],
 ['ss security tls','ss://'+b64('2022-blake3-aes-128-gcm:a2V5')+'@203.0.113.11:443?type=tcp&security=tls&sni=s.example.com#sstls'],
 ['ss security tls ws','ss://'+b64('2022-blake3-aes-128-gcm:a2V5')+'@203.0.113.11:443?type=ws&security=tls&sni=s.example.com&path=%2Fs#sstlsws'],
 ['ss legacy cipher','ss://'+b64('rc4-md5:pw')+'@203.0.113.11:8388#rc4'],
 // SSR
 ['ssr','ssr://'+Buffer.from('203.0.113.12:8443:auth_aes128_md5:aes-256-cfb:tls1.2_ticket_auth:'+b64('ssrpw')+'/?obfsparam='+b64('o.example.com')+'&remarks='+b64('SSR')).toString('base64url')],
 // VMess
 ['vmess tcp','vmess://'+b64(JSON.stringify({v:'2',ps:'vm',add:'8.8.8.8',port:'443',id:uuid,aid:'0',scy:'auto',net:'tcp',type:'none',tls:''}))],
 ['vmess ws tls sni',vmess({ps:'vmws',net:'ws',tls:'tls',sni:'v.example.com',host:'v.example.com',path:'/v'})],
 ['vmess grpc tls',vmess({ps:'vmg',net:'grpc',tls:'tls',path:'svc'})],
 ['vmess legacy aid',vmess({ps:'legacy',aid:'64'})],
 ['vmess scy none',vmess({ps:'none',scy:'none'})],
 ['vmess h2 tls',vmess({ps:'vmh2',net:'h2',tls:'tls',host:'h.example.com',path:'/h'})],
 ['vmess http header',vmess({ps:'vmhdr',type:'http',host:'x.example.com'})],
 ['vmess httpupgrade',vmess({ps:'vmup',net:'httpupgrade',tls:'tls',host:'u.example.com',path:'/u'})],
 // Hysteria2
 ['hy2 obfs','hy2://password@203.0.113.24:443/?sni=quic.test&insecure=0&obfs=salamander&obfs-password=obfs#Hy2'],
 ['hy2 userpass','hysteria2://user:password@203.0.113.24/?sni=quic.test#Hy2auth'],
 ['hy2 mport','hy2://p@8.8.8.8:443/?sni=q.example.com&mport=20000-30000#hop'],
 ['hy2 insecure','hy2://p@8.8.8.8:443/?sni=q.example.com&insecure=1#hyi'],
 ['hy2 pin','hy2://p@8.8.8.8:443/?sni=q.example.com&pinSHA256=AB%3ACD#hypin'],
 // TUIC
 ['tuic','tuic://'+uuid+':tpw@203.0.113.25:443?sni=t.example.com&congestion_control=bbr&alpn=h3#tuic'],
 ['tuic insecure','tuic://'+uuid+':tpw@203.0.113.25:443?sni=t.example.com&allow_insecure=1#tuici'],
 // AnyTLS
 ['anytls sni','anytls://fixture-password@8.8.8.8:443?sni=node.example.com#AnyTLS'],
 ['anytls allowInsecure','anytls://p@8.8.8.8:443?allowInsecure=true#ai'],
 ['anytls insecure','anytls://p@8.8.8.8:443?insecure=1#ai2'],
 ['anytls unknown param','anytls://p@8.8.8.8:443?unknown=1#au'],
 // Other schemes
 ['socks','socks://'+b64('u:p')+'@203.0.113.30:1080#socks'],
 ['http proxy','http://u:p@203.0.113.31:8080#http'],
 ['wireguard','wireguard://key@203.0.113.32:51820#wg'],
 ['broken vmess','vmess://%%%'],
 ['hysteria v1','hysteria://203.0.113.33:443?auth=a&peer=h.example.com&upmbps=10&downmbps=50#hy1'],
];
