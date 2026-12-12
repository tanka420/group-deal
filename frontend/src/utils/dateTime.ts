/** Display time consistently in Asia/Ho_Chi_Minh; API timestamps remain unchanged. */
export function dateTime(value:unknown,language:string,seconds=false):string {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=0)return '—';
 const stamp=seconds?value*1000:value;if(stamp>8640000000000000)return '—';
 return new Intl.DateTimeFormat(language==='en'?'en-GB':'vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(stamp);
}

export function dateOnly(value:unknown,language:string,seconds=false):string {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=0)return '—';
 const stamp=seconds?value*1000:value;if(stamp>8640000000000000)return '—';
 return new Intl.DateTimeFormat(language==='en'?'en-GB':'vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric'}).format(stamp);
}

export function timeOnly(value:unknown,language:string,seconds=false):string {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=0)return '—';
 const stamp=seconds?value*1000:value;if(stamp>8640000000000000)return '—';
 return new Intl.DateTimeFormat(language==='en'?'en-GB':'vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(stamp);
}

/** Parse YYYY-MM-DD or YYYY-MM-DDTHH:mm(:ss) strictly in Asia/Ho_Chi_Minh (+07:00) into Unix seconds. */
export function parseVietnamDateTimeLocal(value:string):number|undefined {
 const trimmed=value.trim();
 if(/^\d{4}-\d{2}-\d{2}$/.test(trimmed)){
  const ms=Date.parse(`${trimmed}T23:59:59+07:00`);
  return Number.isSafeInteger(ms)?Math.floor(ms/1000):undefined;
 }
 if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)){
  const normalized=trimmed.length===16?`${trimmed}:00+07:00`:`${trimmed}+07:00`;
  const ms=Date.parse(normalized);
  return Number.isSafeInteger(ms)?Math.floor(ms/1000):undefined;
 }
 return undefined;
}
