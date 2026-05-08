'use strict';
/* VaultChat v2 — Registered + Anonymous Room Mode */

// ── STATE ─────────────────────────────────────────────────────────────────────
let S = {
  token:null, userId:null, userName:null,
  contacts:[], activeContact:null,
  messages:{}, convKeys:{},
  selfDestruct:0,
  socket:null, unread:{},
  objectURLs:[],
  typingTimer:null,
  // room mode
  roomMode:false,
  roomCode:null, roomName:null, roomPeerName:null,
  roomECDH:null, roomKey:null, roomMessages:[],
};

const $ = id => document.getElementById(id);
const API = async (method, path, body) => {
  const res = await fetch('/api'+path, {
    method, headers:{'Content-Type':'application/json', ...(S.token?{Authorization:'Bearer '+S.token}:{})},
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error || 'Error');
  return d;
};

// ── BOOT ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  const saved = tryParse(localStorage.getItem('vc'));
  if (saved?.token) { S.token=saved.token; S.userId=saved.userId; S.userName=saved.name; }
  setupAuth(); setupApp();
  if (S.token) loadApp(); else showScreen('auth-screen');
  Notification.requestPermission?.();
});

function tryParse(s){try{return JSON.parse(s)}catch{return null}}

// ── AUTH ──────────────────────────────────────────────────────────────────────
function setupAuth(){
  // tabs
  document.querySelectorAll('.tab-btn').forEach(b=>b.addEventListener('click',()=>{
    document.querySelectorAll('.tab-btn').forEach(x=>x.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');
    $('panel-'+b.dataset.tab).classList.add('active');
  }));
  $('btn-login').addEventListener('click', doLogin);
  $('btn-register').addEventListener('click', doRegister);
  $('login-pw').addEventListener('keydown', e=>{ if(e.key==='Enter') doLogin(); });
  // mode selector on auth
  document.querySelectorAll('.mode-card').forEach(c=>c.addEventListener('click',()=>{
    document.querySelectorAll('.mode-card').forEach(x=>x.classList.remove('active'));
    c.classList.add('active');
    $('panel-login').style.display = c.dataset.mode==='registered' ? '' : 'none';
    $('panel-register').style.display = c.dataset.mode==='registered' ? '' : 'none';
    $('auth-tabs').style.display = c.dataset.mode==='registered' ? '' : 'none';
    $('room-auth-panel').style.display = c.dataset.mode==='room' ? '' : 'none';
  }));
  $('btn-room-host').addEventListener('click', doCreateRoom);
  $('btn-room-join').addEventListener('click', doJoinRoom);
  // live code lookup
  $('join-code-input').addEventListener('input', async function(){
    const code = this.value.trim().toUpperCase();
    $('join-lookup').textContent = '';
    if(code.length===8){
      try{ const r=await API('GET','/room/'+code); $('join-lookup').textContent='✓ Room by '+r.hostName; }
      catch{ $('join-lookup').textContent='Room not found'; $('join-lookup').style.color='var(--red)'; return; }
      $('join-lookup').style.color='var(--green)';
    }
  });
}

async function doLogin(){
  const uid=$('login-id').value.trim(), pw=$('login-pw').value, err=$('login-err');
  err.textContent='';
  if(!uid||!pw){err.textContent='Fill all fields.';return;}
  setBusy('btn-login',true,'Logging in…');
  try{
    const d=await API('POST','/login',{userId:uid,password:pw});
    saveSession(d); loadApp();
  }catch(e){err.textContent=e.message;}
  finally{setBusy('btn-login',false,'Login Securely');}
}

async function doRegister(){
  const name=$('reg-name').value.trim(), pw=$('reg-pw').value, pw2=$('reg-pw2').value, err=$('reg-err');
  err.textContent='';
  if(!name){err.textContent='Enter your name.';return;}
  if(pw.length<6){err.textContent='Password min 6 chars.';return;}
  if(pw!==pw2){err.textContent='Passwords do not match.';return;}
  setBusy('btn-register',true,'Creating…');
  try{
    const d=await API('POST','/register',{name,password:pw});
    saveSession(d);
    $('reveal-id').textContent=d.userId;
    openModal('modal-id-reveal');
  }catch(e){err.textContent=e.message;}
  finally{setBusy('btn-register',false,'Create Account');}
}

function saveSession(d){
  S.token=d.token; S.userId=d.userId; S.userName=d.name;
  localStorage.setItem('vc',JSON.stringify({token:d.token,userId:d.userId,name:d.name}));
}

// ── ANONYMOUS ROOM ────────────────────────────────────────────────────────────
async function doCreateRoom(){
  const name=$('room-host-name').value.trim(), err=$('room-err');
  err.textContent='';
  if(!name){err.textContent='Enter your name.';return;}
  setBusy('btn-room-host',true,'Creating room…');
  try{
    const d=await API('POST','/room/create',{hostName:name});
    S.roomMode=true; S.roomCode=d.code; S.roomName=name;
    S.roomECDH = await VC.genECDH();
    S.roomMessages=[];
    // Show waiting modal immediately
    $('room-code-show').textContent=d.code;
    openModal('modal-room-waiting');
    connectSocketRoom('host');
  }catch(e){err.textContent=e.message;}
  finally{setBusy('btn-room-host',false,'Create Room');}
}

async function doJoinRoom(){
  const code=$('join-code-input').value.trim().toUpperCase();
  const name=$('room-join-name').value.trim(), err=$('room-err');
  err.textContent='';
  if(code.length!==8){err.textContent='Enter the 8-character room code.';return;}
  if(!name){err.textContent='Enter your name.';return;}
  setBusy('btn-room-join',true,'Joining…');
  try{
    await API('GET','/room/'+code); // verify exists
    S.roomMode=true; S.roomCode=code; S.roomName=name;
    S.roomECDH=await VC.genECDH();
    S.roomMessages=[];
    connectSocketRoom('guest');
  }catch(e){err.textContent=e.message;}
  finally{setBusy('btn-room-join',false,'Join Room');}
}

function connectSocketRoom(mode){
  const socket = io({ auth:{ mode, roomCode:S.roomCode, myName:S.roomName }, transports:['websocket'] });
  S.socket=socket;

  socket.on('connect', ()=>console.log('[room] connected'));
  socket.on('room:err', msg=>{
    alert('Room error: '+msg);
    socket.disconnect(); S.roomMode=false;
    closeModal('modal-room-waiting');
  });

  socket.on('room:waiting', ()=>{
    // Host waiting for joiner - modal already shown
  });

  socket.on('room:joined', async ({joinerName})=>{
    // HOST: joiner arrived → do ECDH
    S.roomPeerName=joinerName;
    closeModal('modal-room-waiting');
    enterRoomUI();
    // Send our public key
    const pub = await VC.exportECDHPub(S.roomECDH);
    socket.emit('room:pubkey',{pubKey:pub});
  });

  socket.on('room:ready', async ({hostName})=>{
    // GUEST: room is ready → do ECDH
    S.roomPeerName=hostName;
    enterRoomUI();
    const pub = await VC.exportECDHPub(S.roomECDH);
    socket.emit('room:pubkey',{pubKey:pub});
  });

  socket.on('room:pubkey', async ({pubKey,from})=>{
    // Derive shared AES key from their ECDH public key
    S.roomKey = await VC.deriveRoomKey(S.roomECDH, pubKey);
    appendSysMsg('🔒 End-to-end encryption established. Even the server cannot read this conversation.');
  });

  socket.on('room:msg', async payload=>{
    if(!S.roomKey) return;
    const plain = payload.type==='text'
      ? await VC.decrypt(payload.cipher, S.roomKey)
      : null;
    const msg={...payload, plain, mine:false};
    S.roomMessages.push(msg);
    await appendRoomMsg(msg);
    // self-destruct countdown
    if(payload.expiresIn) scheduleRoomExpiry(msg);
  });

  socket.on('room:typing:on',  ({from})=>{ if($('typing-ind')) $('typing-ind').style.display='inline'; });
  socket.on('room:typing:off', ()=>{ if($('typing-ind')) $('typing-ind').style.display='none'; });

  socket.on('room:ended', ({by})=>{
    appendSysMsg('⚠️ '+by+' left. Room destroyed. All messages gone.');
    $('room-ended-banner') && ($('room-ended-banner').style.display='');
    disableInput();
    S.roomKey=null;
  });

  socket.on('disconnect', ()=>{
    if(S.roomMode && S.activeContact?.isRoom){
      appendSysMsg('⚠️ Disconnected from room.');
      disableInput();
    }
  });
}

function enterRoomUI(){
  showScreen('app-screen');
  S.activeContact = { isRoom:true, id:'room', name:S.roomPeerName||'Peer' };
  renderContactList();
  openChatUI({ isRoom:true, name:S.roomPeerName||'Peer', code:S.roomCode });
  addRoomEntry();
}

function addRoomEntry(){
  const list=$('contact-list');
  // Remove old room entry
  list.querySelector('.room-entry')?.remove();
  list.querySelector('.list-divider')?.remove();
  const div=document.createElement('div');
  div.className='list-divider'; div.textContent='Anonymous Room';
  const entry=document.createElement('div');
  entry.className='room-entry active';
  entry.innerHTML=`<div class="room-av">🔥</div><div class="room-info"><div class="room-name">Room #${S.roomCode}</div><div class="room-sub">with ${esc(S.roomPeerName||'waiting…')}</div></div>`;
  entry.onclick=()=>openChatUI({isRoom:true,name:S.roomPeerName||'Peer',code:S.roomCode});
  list.prepend(entry);
  list.prepend(div);
}

// ── APP LOAD ──────────────────────────────────────────────────────────────────
async function loadApp(){
  showScreen('app-screen');
  $('my-name').textContent=S.userName;
  $('my-id').textContent='#'+S.userId;
  await loadContacts();
  connectSocket();
}

async function loadContacts(){
  try{ S.contacts=await API('GET','/contacts'); renderContactList(); }catch{}
}

// ── SOCKET (registered) ────────────────────────────────────────────────────
function connectSocket(){
  const socket=io({auth:{token:S.token},transports:['websocket']});
  S.socket=socket;
  const dot=$('ws-dot');
  socket.on('connect',()=>{ dot.className='ws-dot on'; dot.title='Connected';
    if(S.contacts.length) socket.emit('presence:req',{ids:S.contacts.map(c=>c.id)}); });
  socket.on('disconnect',()=>{ dot.className='ws-dot'; dot.title='Disconnected'; });
  socket.on('connect_error',()=>{ dot.className='ws-dot err'; });

  socket.on('msg:new', async p=>{
    const msg={id:p.id,sender_id:p.from,receiver_id:S.userId,ciphertext:p.cipher,type:p.type||'text',mime_type:p.mime,sent_at:p.sent_at,expires_at:p.expiresAt,deleted:0};
    if(!S.messages[p.from]) S.messages[p.from]=[];
    S.messages[p.from].push(msg);
    if(S.activeContact?.id===p.from){ await appendMessage(msg,p.from); }
    else{ S.unread[p.from]=(S.unread[p.from]||0)+1; renderContactList(); notify(p.from); }
    if(p.expiresAt) scheduleExpiry(msg,p.from);
  });
  socket.on('msg:del',({id})=>markDel(id,false));
  socket.on('msg:exp',({id})=>markDel(id,true));
  socket.on('typing:on', ({from})=>{ if(S.activeContact?.id===from) $('typing-ind').style.display='inline'; });
  socket.on('typing:off',({from})=>{ if(S.activeContact?.id===from) $('typing-ind').style.display='none'; });
  socket.on('presence:res', stats=>Object.entries(stats).forEach(([uid,on])=>setPresence(uid,on)));
  socket.on('presence:upd',({uid,on})=>{ setPresence(uid,on);
    if(S.activeContact?.id===uid){ const s=$('chat-status'); s.textContent=on?'online':'offline'; s.className='chat-status'+(on?' on':''); }});
}

// ── UI SETUP ──────────────────────────────────────────────────────────────────
function setupApp(){
  $('btn-logout').addEventListener('click', doLogout);
  $('btn-add-contact').addEventListener('click', ()=>openModal('modal-add'));
  $('btn-open-room').addEventListener('click', ()=>openModal('modal-room'));
  $('btn-do-add').addEventListener('click', doAddContact);
  $('btn-send').addEventListener('click', sendMsg);
  $('btn-attach').addEventListener('click', ()=>$('file-input').click());
  $('file-input').addEventListener('change', handleFile);
  $('contact-search').addEventListener('input', function(){
    const q=this.value.toLowerCase();
    document.querySelectorAll('.ci').forEach(el=>el.style.display=el.dataset.name.toLowerCase().includes(q)?'':'none');
  });
  $('msg-input').addEventListener('keydown', e=>{ if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMsg();} });
  $('msg-input').addEventListener('input', function(){
    this.style.height='auto'; this.style.height=Math.min(this.scrollHeight,110)+'px';
    if(S.activeContact&&S.socket){
      if(S.activeContact.isRoom) S.socket.emit('room:typing:on');
      else S.socket.emit('typing:on',{to:S.activeContact.id});
      clearTimeout(S.typingTimer);
      S.typingTimer=setTimeout(()=>{
        if(S.activeContact?.isRoom) S.socket.emit('room:typing:off');
        else S.socket.emit('typing:off',{to:S.activeContact.id});
      },1500);
    }
  });
  document.querySelectorAll('.t-opt').forEach(b=>b.addEventListener('click',()=>{
    document.querySelectorAll('.t-opt').forEach(x=>x.classList.remove('active'));
    b.classList.add('active'); S.selfDestruct=Number(b.dataset.s);
  }));
  $('add-cid').addEventListener('input', async function(){
    if(this.value.length===5){
      try{ const u=await API('GET','/user/'+this.value); $('add-res').textContent='✓ '+u.name; if(!$('add-nick').value)$('add-nick').value=u.name; }
      catch{ $('add-res').textContent=''; }
    } else $('add-res').textContent='';
  });
  document.addEventListener('click', e=>{ if(e.target.classList.contains('overlay')) e.target.classList.remove('open'); });
}

// ── CONTACTS ─────────────────────────────────────────────────────────────────
function renderContactList(){
  const list=$('contact-list');
  // Keep room entry if present
  const roomDiv=list.querySelector('.list-divider');
  const roomEntry=list.querySelector('.room-entry');
  list.innerHTML='';
  if(roomDiv) list.appendChild(roomDiv);
  if(roomEntry) list.appendChild(roomEntry);

  if(!S.contacts.length){
    list.insertAdjacentHTML('beforeend','<div class="empty-list">No contacts yet.<br>Tap ＋ to add.</div>');
    return;
  }
  S.contacts.forEach(c=>{
    const msgs=S.messages[c.id]||[];
    const last=msgs[msgs.length-1];
    const unread=S.unread[c.id]||0;
    const div=document.createElement('div');
    div.className='ci'+(S.activeContact?.id===c.id?' active':'');
    div.dataset.id=c.id; div.dataset.name=c.nickname||c.name;
    div.innerHTML=`<div class="ci-av">${(c.nickname||c.name)[0].toUpperCase()}<div class="dot"></div></div>
      <div class="ci-info"><div class="ci-name">${esc(c.nickname||c.name)}</div><div class="ci-sub">#${c.id}</div></div>
      <div class="ci-meta">${last?`<div class="ci-time">${fmtTime(last.sent_at*1000)}</div>`:''} ${unread?`<div class="ci-badge">${unread>9?'9+':unread}</div>`:''}</div>`;
    div.addEventListener('click',()=>openChat(c));
    list.appendChild(div);
  });
  if(S.socket&&S.contacts.length) S.socket.emit('presence:req',{ids:S.contacts.map(c=>c.id)});
}

async function doAddContact(){
  const cid=$('add-cid').value.trim(), nick=$('add-nick').value.trim(), err=$('add-err');
  err.textContent='';
  if(cid.length!==5){err.textContent='5-digit ID required.';return;}
  setBusy('btn-do-add',true,'Adding…');
  try{
    const c=await API('POST','/contacts',{contactId:cid,nickname:nick||undefined});
    S.contacts.push(c); renderContactList(); closeModal('modal-add');
    $('add-cid').value=''; $('add-nick').value=''; $('add-res').textContent='';
  }catch(e){err.textContent=e.message;}
  finally{setBusy('btn-do-add',false,'Add Contact');}
}

// ── OPEN CHAT ─────────────────────────────────────────────────────────────────
async function openChat(contact){
  S.activeContact=contact; S.unread[contact.id]=0;
  renderContactList();
  openChatUI(contact);
  if(!S.convKeys[contact.id])
    S.convKeys[contact.id]=await VC.convKey(S.userId,contact.id,S.token);
  try{ const msgs=await API('GET','/messages/'+contact.id); S.messages[contact.id]=msgs; }catch{}
  await renderMessages(contact.id);
  S.socket?.emit('presence:req',{ids:[contact.id]});
}

function openChatUI(contact){
  $('no-chat').style.display='none';
  const cv=$('chat-view'); cv.style.display='flex';
  $('room-ended-banner') && ($('room-ended-banner').style.display='none');
  $('chat-av').textContent=contact.isRoom?'🔥':(contact.nickname||contact.name)[0].toUpperCase();
  $('chat-av').className='chat-av'+(contact.isRoom?' room-av-hdr':'');
  $('chat-name').textContent=contact.isRoom?`Room #${contact.code} · ${contact.name}`:(contact.nickname||contact.name)+' (#'+(contact.id)+')';
  $('chat-status').textContent=contact.isRoom?'anonymous · ephemeral':'offline';
  $('chat-status').className='chat-status'+(contact.isRoom?' on':'');
  $('typing-ind').style.display='none';
  $('timer-bar').style.display=contact.isRoom?'none':'';
  if(contact.isRoom) $('messages').innerHTML='';
}

// ── MESSAGES ──────────────────────────────────────────────────────────────────
async function renderMessages(cid){
  const el=$('messages'); el.innerHTML='';
  S.objectURLs.forEach(u=>URL.revokeObjectURL(u)); S.objectURLs=[];
  const msgs=S.messages[cid]||[];
  let lastDate=null;
  for(const m of msgs){
    const d=new Date(m.sent_at*1000).toDateString();
    if(d!==lastDate){ lastDate=d; addDateDivider(el,d); }
    await appendMessage(m,cid,false);
  }
  el.scrollTop=el.scrollHeight;
}

function addDateDivider(el,d){
  const div=document.createElement('div');
  div.className='date-div';
  div.innerHTML=`<span>${d===new Date().toDateString()?'Today':d}</span>`;
  el.appendChild(div);
}

async function appendMessage(msg, cid, scroll=true){
  const el=$('messages');
  const key=S.convKeys[cid];
  const isMe=msg.sender_id===S.userId;
  const contact=S.contacts.find(c=>c.id===cid)||{name:'?',nickname:null};
  const senderName=isMe?S.userName:(contact.nickname||contact.name);

  const row=document.createElement('div');
  row.className='mg'+(isMe?' mine':'');
  row.dataset.id=msg.id;

  let html='';
  if(msg.deleted){ html=`<div class="bubble deleted">🚫 Deleted</div>`; }
  else if(msg.type==='text'){
    const plain=key?await VC.decrypt(msg.ciphertext,key):'[no key]';
    html=`<div class="bubble">${esc(plain)}</div>`;
  } else if(msg.type==='image'){
    const url=key?await VC.decryptFile(msg.ciphertext,msg.mime_type||'image/jpeg',key):null;
    if(url){ S.objectURLs.push(url); html=`<div class="bubble"><img src="${url}" class="zoomable" style="cursor:zoom-in;max-width:200px;border-radius:8px;display:block;"></div>`; }
    else html=`<div class="bubble deleted">[image]</div>`;
  } else if(msg.type==='video'){
    const url=key?await VC.decryptFile(msg.ciphertext,msg.mime_type||'video/mp4',key):null;
    if(url){ S.objectURLs.push(url); html=`<div class="bubble"><video controls src="${url}" style="max-width:240px;border-radius:8px;display:block;"></video></div>`; }
    else html=`<div class="bubble deleted">[video]</div>`;
  }

  let timerHtml='';
  if(msg.expires_at&&!msg.deleted){
    const left=msg.expires_at-Math.floor(Date.now()/1000);
    if(left>0) timerHtml=`<span class="msg-timer" id="t-${msg.id}">⏱ ${fmtDur(left)}</span>`;
  }

  const delBtn=isMe&&!msg.deleted?`<button class="del-btn" onclick="deleteMsg('${msg.id}','${cid}')">✕</button>`:'';

  row.innerHTML=`<div class="mg-av">${senderName[0].toUpperCase()}</div>
    <div class="mg-body">
      <div class="mg-sender">${esc(senderName)}</div>
      ${html}
      <div class="msg-foot">
        <span class="msg-time">${fmtTime(msg.sent_at*1000)}</span>
        <span class="msg-enc">🔒</span>
        ${timerHtml}${delBtn}
      </div>
    </div>`;
  // Attach zoom safely after DOM build
  row.querySelectorAll('img.zoomable').forEach(img=>{
    img.addEventListener('click', ()=>zoomImg(img.src));
  });
  el.appendChild(row);
  if(scroll) el.scrollTop=el.scrollHeight;
  if(msg.expires_at&&!msg.deleted) scheduleExpiry(msg,cid);
}

// ── ROOM MESSAGES ─────────────────────────────────────────────────────────────
async function appendRoomMsg(payload, scroll=true){
  const el=$('messages');
  if(!S.roomKey) return;
  const isMe=payload.mine;
  const senderName=isMe?S.roomName:S.roomPeerName;
  const row=document.createElement('div');
  row.className='mg'+(isMe?' mine':'');
  row.dataset.rid=payload.id||Date.now();

  let html='';
  if(payload.type==='text'){
    const plain=isMe?payload.plain:await VC.decrypt(payload.cipher,S.roomKey);
    html=`<div class="bubble">${esc(plain||'')}</div>`;
  } else if(payload.type==='image'||payload.type==='video'){
    const url=isMe?payload.localUrl:await VC.decryptFile(payload.cipher,payload.mime,S.roomKey);
    if(payload.type==='image') html=`<div class="bubble"><img src="${url}" class="zoomable" style="cursor:zoom-in;max-width:200px;border-radius:8px;display:block;"></div>`;
    else html=`<div class="bubble"><video controls src="${url}" style="max-width:240px;border-radius:8px;display:block;"></video></div>`;
    if(url&&!isMe) S.objectURLs.push(url);
  }

  let timerHtml='';
  if(payload.expiresIn&&!payload.expired){
    timerHtml=`<span class="msg-timer" id="tr-${payload.id||Date.now()}">⏱ ${fmtDur(payload.expiresIn)}</span>`;
  }

  row.innerHTML=`<div class="mg-av">${senderName[0].toUpperCase()}</div>
    <div class="mg-body">
      <div class="mg-sender">${esc(senderName)}</div>${html}
      <div class="msg-foot">
        <span class="msg-time">${fmtTime(Date.now())}</span>
        <span class="msg-enc">🔒 E2E</span>
        ${timerHtml}
      </div>
    </div>`;
  // Attach zoom click safely after DOM insertion
  row.querySelectorAll('img.zoomable').forEach(img=>{
    img.addEventListener('click', ()=>zoomImg(img.src));
  });
  el.appendChild(row);
  if(scroll) el.scrollTop=el.scrollHeight;
  if(payload.expiresIn) scheduleRoomExpiry(payload);
}

function appendSysMsg(text){
  const el=$('messages');
  const d=document.createElement('div');
  d.className='sys-msg'; d.textContent=text;
  el.appendChild(d);
  el.scrollTop=el.scrollHeight;
}

// ── SEND ──────────────────────────────────────────────────────────────────────
async function sendMsg(){
  const input=$('msg-input');
  const text=input.value.trim();
  if(!text||!S.activeContact) return;

  if(S.activeContact.isRoom){
    // Room mode
    if(!S.roomKey){ alert('Encryption not ready yet. Wait for peer.'); return; }
    const cipher=await VC.encrypt(text,S.roomKey);
    const id='rm-'+Date.now();
    const expiresIn=S.selfDestruct||undefined;
    const payload={id,cipher,plain:text,type:'text',mine:true,expiresIn};
    S.roomMessages.push(payload);
    await appendRoomMsg(payload);
    S.socket.emit('room:msg',{id,cipher,type:'text',mime:null,expiresIn});
  } else {
    // Registered mode
    const key=S.convKeys[S.activeContact.id];
    if(!key) return;
    const cipher=await VC.encrypt(text,key);
    const expiresIn=S.selfDestruct||undefined;
    input.value=''; input.style.height='auto';
    S.socket?.emit('typing:off',{to:S.activeContact.id});
    try{
      const saved=await API('POST','/messages',{receiverId:S.activeContact.id,ciphertext:cipher,type:'text',expiresIn});
      const msg={id:saved.id,sender_id:S.userId,receiver_id:S.activeContact.id,ciphertext:cipher,type:'text',sent_at:saved.sent_at,expires_at:saved.expires_at,deleted:0};
      if(!S.messages[S.activeContact.id]) S.messages[S.activeContact.id]=[];
      S.messages[S.activeContact.id].push(msg);
      await appendMessage(msg,S.activeContact.id);
      S.socket?.emit('msg:send',{id:saved.id,to:S.activeContact.id,cipher,type:'text',sent_at:saved.sent_at,expiresAt:saved.expires_at});
    }catch(e){alert('Send failed: '+e.message);}
  }
  input.value=''; input.style.height='auto';
}

async function handleFile(e){
  const file=e.target.files[0]; e.target.value='';
  if(!file||!S.activeContact) return;
  const type=file.type.startsWith('video')?'video':'image';
  const MAX=type==='image'?10*1024*1024:50*1024*1024;
  if(file.size>MAX){alert('File too large.');return;}

  if(S.activeContact.isRoom){
    if(!S.roomKey){alert('Wait for encryption to be ready.');return;}
    const {cipher,mime}=await VC.encryptFile(file,S.roomKey);
    const localUrl=URL.createObjectURL(file);
    S.objectURLs.push(localUrl);
    const id='rm-'+Date.now();
    const expiresIn=S.selfDestruct||undefined;
    await appendRoomMsg({id,cipher,type,mime,localUrl,mine:true,expiresIn});
    S.socket.emit('room:msg',{id,cipher,type,mime,expiresIn});
  } else {
    const key=S.convKeys[S.activeContact.id];
    if(!key) return;
    const {cipher,mime}=await VC.encryptFile(file,key);
    const expiresIn=S.selfDestruct||undefined;
    try{
      const saved=await API('POST','/messages',{receiverId:S.activeContact.id,ciphertext:cipher,type,mimeType:mime,expiresIn});
      const msg={id:saved.id,sender_id:S.userId,receiver_id:S.activeContact.id,ciphertext:cipher,type,mime_type:mime,sent_at:saved.sent_at,expires_at:saved.expires_at,deleted:0};
      if(!S.messages[S.activeContact.id]) S.messages[S.activeContact.id]=[];
      S.messages[S.activeContact.id].push(msg);
      await appendMessage(msg,S.activeContact.id);
      S.socket?.emit('msg:send',{id:saved.id,to:S.activeContact.id,cipher,type,mime,sent_at:saved.sent_at,expiresAt:saved.expires_at});
    }catch(e){alert('Upload failed: '+e.message);}
  }
}

// ── SELF-DESTRUCT ─────────────────────────────────────────────────────────────
function scheduleExpiry(msg,cid){
  const left=msg.expires_at-Math.floor(Date.now()/1000);
  if(left<=0){handleExpiry(msg.id,cid);return;}
  const tick=setInterval(()=>{
    const l=msg.expires_at-Math.floor(Date.now()/1000);
    const el=document.getElementById('t-'+msg.id);
    if(el) el.textContent='⏱ '+fmtDur(Math.max(0,l));
    if(l<=0){clearInterval(tick);handleExpiry(msg.id,cid);}
  },1000);
  setTimeout(()=>handleExpiry(msg.id,cid),left*1000);
}
function handleExpiry(id,cid){
  const m=S.messages[cid]?.find(x=>x.id===id);
  if(m) m.deleted=1;
  markDel(id,true);
  S.socket?.emit('msg:exp',{id,to:cid});
}
function scheduleRoomExpiry(payload){
  const id=payload.id||payload.rid;
  const secs=payload.expiresIn;
  if(!secs) return;
  const tick=setInterval(()=>{
    const el=document.getElementById('tr-'+id);
    // decrement based on creation time (approximate)
  },1000);
  setTimeout(()=>{
    clearInterval(tick);
    const row=document.querySelector(`[data-rid="${id}"]`);
    if(row){const b=row.querySelector('.bubble');if(b){b.className='bubble deleted';b.textContent='⏱ Message self-destructed';}}
  },secs*1000);
}
function markDel(id,expired=false){
  const row=document.querySelector(`.mg[data-id="${id}"]`);
  if(!row) return;
  const b=row.querySelector('.bubble');
  if(b){b.className='bubble deleted';b.textContent=expired?'⏱ Self-destructed':'🚫 Deleted';}
  row.querySelector('.msg-timer')?.remove();
  row.querySelector('.del-btn')?.remove();
}

async function deleteMsg(id,cid){
  if(!confirm('Delete this message?')) return;
  try{
    await API('DELETE','/messages/'+id);
    const m=S.messages[cid]?.find(x=>x.id===id);
    if(m) m.deleted=1;
    markDel(id,false);
    S.socket?.emit('msg:del',{id,to:cid});
  }catch(e){alert(e.message);}
}

// ── LOGOUT / LEAVE ROOM ───────────────────────────────────────────────────────
function doLogout(){
  S.socket?.disconnect();
  S.objectURLs.forEach(u=>URL.revokeObjectURL(u));
  localStorage.removeItem('vc');
  location.reload();
}

// ── HELPERS ───────────────────────────────────────────────────────────────────
function showScreen(id){
  document.querySelectorAll('.screen').forEach(s=>s.classList.remove('active'));
  $(id).classList.add('active');
}
function openModal(id){ const el=$(id); if(el) el.classList.add('open'); }
function closeModal(id){ const el=$(id); if(el) el.classList.remove('open'); }
window.closeModal = closeModal;
window.openModal  = openModal;

function setBusy(id,on,label){
  const b=$(id); b.disabled=on;
  if(label) b.textContent=label;
}
function setPresence(uid,on){
  const dot=document.querySelector(`.ci[data-id="${uid}"] .dot`);
  if(dot) dot.className='dot'+(on?' on':'');
}
function disableInput(){
  $('msg-input').disabled=true;
  $('btn-send').disabled=true;
}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>');}
function fmtTime(ts){return new Date(ts).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});}
function fmtDur(s){if(s>=86400)return Math.floor(s/86400)+'d';if(s>=3600)return Math.floor(s/3600)+'h '+Math.floor((s%3600)/60)+'m';if(s>=60)return Math.floor(s/60)+'m '+(s%60)+'s';return s+'s';}
function notify(fromId){
  const c=S.contacts.find(x=>x.id===fromId);
  if(Notification.permission==='granted') new Notification('VaultChat — '+(c?.name||fromId),{body:'🔒 New encrypted message'});
}
function zoomImg(url){$('zoom-img').src=url;openModal('modal-zoom');}
window.zoomImg=zoomImg;
window.deleteMsg=deleteMsg;

// eye toggles
window.toggleEye=(id,btn)=>{
  const el=$(id); el.type=el.type==='password'?'text':'password';
  btn.style.opacity=el.type==='text'?'1':'0.4';
};
