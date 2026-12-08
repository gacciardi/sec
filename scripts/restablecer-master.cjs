'use strict';
// Run ONLY from the service's private interactive console:
// node scripts/restablecer-master.cjs
const readline=require('node:readline'),{Writable}=require('node:stream');
function salidaPrivada(escribir){let oculta=false;const output=new Writable({write(chunk,encoding,done){if(!oculta)escribir(chunk);done();}});output.isTTY=true;return {output,ocultar:v=>{oculta=v;}};}
async function main(){
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Abrí la consola interactiva privada del servidor. No pases contraseñas como argumentos o variables.');
 if(process.argv.length!==2)throw Error('No pases la contraseña en la línea de comandos.');
 const db=require('../src/config/database'),S=require('../src/services/recuperar-master');let rl,clave='',confirmacion='';
 try{
  const previo=await S.consultar(db);process.stdout.write('\nRESTABLECER MASTER GLOBAL · '+previo.nombre+' '+previo.apellido+'\nLa nueva contraseña se aplica al Master de todas las empresas.\nLas claves ingresadas quedarán ocultas y no se guardan en archivos ni en el historial.\n\n');
  const privado=salidaPrivada(b=>process.stdout.write(b));rl=readline.createInterface({input:process.stdin,output:privado.output,terminal:true,historySize:0});
  const preguntar=texto=>new Promise((resolve,reject)=>{const cancelar=()=>{privado.ocultar(false);rl.close();reject(Error('Operación cancelada.'));};rl.once('SIGINT',cancelar);rl.question(texto,valor=>{rl.removeListener('SIGINT',cancelar);privado.ocultar(false);process.stdout.write('\n');resolve(valor);});privado.ocultar(true);});
  clave=await preguntar('Contraseña nueva (12 a 128 caracteres): ');confirmacion=await preguntar('Repetir contraseña nueva: ');try{S.validar(clave,confirmacion);}catch(e){privado.ocultar(false);process.stdout.write(e.message+'\nNo se cambió la contraseña. Podés ejecutar nuevamente el comando.\n');return;}rl.close();rl=null;
  await S.restablecer(db,previo,clave,confirmacion);clave='';confirmacion='';process.stdout.write('\nLISTO: contraseña del Master restablecida y sesiones anteriores cerradas.\nIngresá a SEC con empresa Safe, usuario Master y la nueva contraseña.\n');
 }finally{clave='';confirmacion='';if(rl)rl.close();await db.end();}
}
if(require.main===module)main().catch(()=>{process.stderr.write('\nNo se pudo confirmar el restablecimiento. No se muestra ni registra ninguna contraseña. Revisá el estado antes de repetir la operación.\n');process.exitCode=1;});
module.exports={salidaPrivada};
