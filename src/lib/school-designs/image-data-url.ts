// Parse only the image grammar used by the existing save/store path. The payload
// can be tens of megabytes; avoid a capturing regex over it (V8 can overflow).
export function parseImageDataUrl(value:unknown):{mime:"image/png"|"image/jpeg",payload:string}|null{
 if(typeof value!=="string")return null;
 const mime=value.startsWith("data:image/png;base64,")?"image/png":value.startsWith("data:image/jpeg;base64,")?"image/jpeg":null;
 if(!mime)return null;
 const payload=value.slice(mime==="image/png"?22:23);
 let end=payload.length;
 if(!end)return null;
 if(payload.charCodeAt(end-1)===61)end--;
 if(end&&payload.charCodeAt(end-1)===61)end--;
 if(!end)return null;
 for(let i=0;i<end;i++){
  const c=payload.charCodeAt(i);
  if(!((c>=65&&c<=90)||(c>=97&&c<=122)||(c>=48&&c<=57)||c===43||c===47))return null;
 }
 return {mime,payload};
}
