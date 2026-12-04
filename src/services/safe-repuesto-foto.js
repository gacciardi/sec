'use strict';
function validar(f){if(!f?.buffer||!Buffer.isBuffer(f.buffer)||!f.buffer.length||f.buffer.length>2097152)throw Object.assign(Error('Tomá una foto de hasta 2 MB.'),{status:400});
 const b=f.buffer,jpeg=b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255,png=b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(!jpeg&&!png)throw Object.assign(Error('La foto debe ser JPG o PNG.'),{status:400});
 return jpeg?'image/jpeg':'image/png';
}
module.exports={validar};
