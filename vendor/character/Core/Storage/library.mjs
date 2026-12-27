new TextEncoder();
async function sha(blob){
 const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
 return Array.from(new Uint8Array(bytes),c=>c.toString(16).padStart(2,'0')).join('')
}

export { sha };
