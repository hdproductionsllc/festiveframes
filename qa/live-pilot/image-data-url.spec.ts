import {it,expect} from "vitest";
import {parseImageDataUrl} from "@/lib/school-designs/image-data-url";
it("linear validation handles 28MiB decoded production-sized payload without stack overflow",()=>{
 const payload="A".repeat(4*Math.ceil(28*1024*1024/3));
 expect(parseImageDataUrl("data:image/png;base64,"+payload)?.payload).toBe(payload);
});
it("preserves PNG/JPEG grammar and rejects invalid bytes, misplaced padding and wrong MIME",()=>{
 expect(parseImageDataUrl("data:image/jpeg;base64,YQ==")).toEqual({mime:"image/jpeg",payload:"YQ=="});
 for(const s of ["data:image/png;base64,","data:image/png;base64,=YQ","data:image/png;base64,YQ===","data:image/png;base64,YQ==\n","data:image/gif;base64,YQ==","data:image/png;base64,Y Q=="])expect(parseImageDataUrl(s)).toBeNull();
});
