'use strict';
const {distanciaMetros}=require('./distribucion-aviso-cercania');
function periodo(desde,hasta){
 const valid=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
 if(!valid(desde)||!valid(hasta)||hasta<desde||(Date.parse(hasta)-Date.parse(desde))/86400000>30)throw Object.assign(Error('Elegí un período válido de hasta 31 días.'),{status:400});return [desde,hasta];
}
function detenciones(puntos,minutos,fuente,ahora=Date.now()){
 const salida=[];let grupo=[];
 const cerrar=()=>{if(grupo.length>=2){const primero=grupo[0],ultimo=grupo.at(-1),duracion=(Date.parse(ultimo.fecha)-Date.parse(primero.fecha))/60000;if(duracion>=minutos)salida.push({desde:primero.fecha,hasta:ultimo.fecha,minutos:Math.floor(duracion),latitud:Number(primero.latitud),longitud:Number(primero.longitud),en_curso:ahora-Date.parse(ultimo.fecha)>=0&&ahora-Date.parse(ultimo.fecha)<=120000});}grupo=[];};
 for(const p of [...puntos].sort((a,b)=>Date.parse(a.fecha)-Date.parse(b.fecha))){
  const latitud=Number(p.latitud),longitud=Number(p.longitud),fecha=Date.parse(p.fecha);
  if(p.latitud==null||p.longitud==null||!Number.isFinite(latitud)||!Number.isFinite(longitud)||Math.abs(latitud)>90||Math.abs(longitud)>180||!Number.isFinite(fecha)||fecha>ahora||(fuente==='CELULAR'&&(p.precision_metros==null||!Number.isFinite(Number(p.precision_metros))||Number(p.precision_metros)<0||Number(p.precision_metros)>60))||(fuente==='CUSAT'&&p.velocidad!=null&&Number(p.velocidad)>5)){cerrar();continue;}
  const punto={...p,latitud,longitud};
  if(grupo.length&&(fecha-Date.parse(grupo.at(-1).fecha)>180000||new Date(fecha).toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'})!==new Date(grupo[0].fecha).toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'})||distanciaMetros(punto,grupo[0])>100))cerrar();
  if(!grupo.length||fecha>Date.parse(grupo.at(-1).fecha))grupo.push(punto);
 }
 cerrar();return salida;
}
module.exports={periodo,detenciones};
