export function isTrustedRenderer(url:string,development=false):boolean {
  try {const u=new URL(url);return u.href==='winshaw://app/index.html' || (development && u.origin==='http://127.0.0.1:5173' && u.pathname==='/');}catch{return false;}
}
export function escapeHTML(text:string):string {return String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));}
export function validAuthAnswers(value:unknown,count:number):value is string[] {
  return Array.isArray(value)&&value.length===count&&value.every(answer=>typeof answer==='string'&&answer.length<=65536);
}
