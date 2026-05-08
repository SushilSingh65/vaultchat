/* VaultChat Crypto Engine v2
   - AES-256-GCM for all message encryption
   - ECDH (P-256) for anonymous room key exchange
   - PBKDF2 for conversation key derivation (registered mode)
   Server NEVER sees plaintext. ISP sees only TLS-encrypted WebSocket frames
   containing AES-GCM ciphertext. Zero knowledge server design.
*/
const VC = (() => {
  const subtle = crypto.subtle;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function b64(arr) {
    let s=''; new Uint8Array(arr).forEach(b=>s+=String.fromCharCode(b));
    return btoa(s);
  }
  function unb64(s) {
    const str=atob(s); const a=new Uint8Array(str.length);
    for(let i=0;i<str.length;i++) a[i]=str.charCodeAt(i);
    return a;
  }

  // ── AES-GCM ──────────────────────────────────────────────────────────────
  async function genAES() {
    return subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
  }
  async function exportAES(k) {
    return b64(await subtle.exportKey('raw',k));
  }
  async function importAES(b) {
    return subtle.importKey('raw',unb64(b),{name:'AES-GCM'},false,['encrypt','decrypt']);
  }

  async function encrypt(plain, key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({name:'AES-GCM',iv}, key, enc.encode(plain));
    return b64(iv)+'.'+b64(ct);
  }
  async function decrypt(data, key) {
    try {
      const [iv64,ct64]=data.split('.');
      const pt = await subtle.decrypt({name:'AES-GCM',iv:unb64(iv64)},key,unb64(ct64));
      return dec.decode(pt);
    } catch { return '[unable to decrypt]'; }
  }

  async function encryptFile(file, key) {
    const iv  = crypto.getRandomValues(new Uint8Array(12));
    const ab  = await file.arrayBuffer();
    const ct  = await subtle.encrypt({name:'AES-GCM',iv}, key, ab);
    return { cipher: b64(iv)+'.'+b64(ct), mime: file.type };
  }
  async function decryptFile(cipher, mime, key) {
    try {
      const [iv64,ct64]=cipher.split('.');
      const buf = await subtle.decrypt({name:'AES-GCM',iv:unb64(iv64)},key,unb64(ct64));
      return URL.createObjectURL(new Blob([buf],{type:mime}));
    } catch { return null; }
  }

  // Derive a deterministic conversation key from token + sorted pair IDs
  async function convKey(myId, theirId, token) {
    const pair=[myId,theirId].sort().join(':');
    const km = await subtle.importKey('raw',enc.encode(token+pair),'PBKDF2',false,['deriveKey']);
    return subtle.deriveKey(
      {name:'PBKDF2',salt:enc.encode('vc-conv-v2-'+pair),iterations:100000,hash:'SHA-256'},
      km, {name:'AES-GCM',length:256}, false, ['encrypt','decrypt']
    );
  }

  // ── ECDH for anonymous rooms ──────────────────────────────────────────────
  async function genECDH() {
    return subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);
  }
  async function exportECDHPub(pair) {
    return b64(await subtle.exportKey('raw', pair.publicKey));
  }
  async function deriveRoomKey(myPair, theirPubB64) {
    const theirPub = await subtle.importKey(
      'raw', unb64(theirPubB64), {name:'ECDH',namedCurve:'P-256'}, false, []
    );
    return subtle.deriveKey(
      {name:'ECDH',public:theirPub},
      myPair.privateKey,
      {name:'AES-GCM',length:256}, false, ['encrypt','decrypt']
    );
  }

  return { genAES, exportAES, importAES, encrypt, decrypt, encryptFile, decryptFile, convKey, genECDH, exportECDHPub, deriveRoomKey };
})();
