/** Poll in Node so an async false result is awaited rather than treated as a truthy Promise. */
export async function waitUntil(check:()=>boolean|Promise<boolean>,label:string,timeout=15000,interval=50):Promise<void>{
  const deadline=Date.now()+timeout;
  while(true){
    if(await check())return;
    if(Date.now()>=deadline)throw new Error(`Timed out: ${label}`);
    await new Promise(resolve=>setTimeout(resolve,interval));
  }
}
