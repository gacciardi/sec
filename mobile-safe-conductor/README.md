# Safe · Conductor 1.1.0

Aplicación Android independiente (`com.safe.logistic.conductor`), Android 8 o posterior.

## Uso

Ingresar con el legajo y la contraseña del usuario CONDUCTOR de Safe. Los clientes son las concesionarias. El chofer ve únicamente sus viajes asignados y sus entregas, en el orden del recorrido aprobado: domicilio, contacto, mercadería, cantidad, peso y dimensiones. Puede abrir Maps, llamar y registrar la entrega indicando receptor y comprobante.

La salida del viaje sigue a cargo de la oficina, después de preparar la carga en Warehouse. Registrar la última entrega finaliza el viaje según las reglas existentes del servidor.

Cuando el viaje está configurado con CUSAT, la ubicación proviene del camión. Con CELULAR, el chofer activa el seguimiento y concede los permisos de ubicación. El servicio continúa con una notificación visible y permite detenerlo. Solo transmite posiciones recientes, no conserva una cola de ubicaciones antiguas. Se detiene cuando vence la sesión o el servidor informa que el viaje ya no usa seguimiento por celular o terminó. El sistema operativo o el ahorro de batería del fabricante pueden interrumpirlo; verificar en el teléfono real.

La sesión está cifrada con Android Keystore y las copias de seguridad de datos de la aplicación están deshabilitadas. No se guarda la contraseña. La APK no contiene credenciales, claves de Maps ni de Cusat.

## Construcción

Con Node.js, JDK y Android SDK instalados: definir `ANDROID_HOME` y `JAVA_HOME` y ejecutar `node build-apk.cjs`. El script usa build-tools 36.0.0 y plataforma android-36.1. Compila Java, genera DEX, empaqueta, alinea, firma y verifica el APK sin descargar dependencias.

El directorio local `private/` contiene el certificado de firma y su contraseña. Conservarlo en una copia privada: será necesario para firmar futuras actualizaciones compatibles. Nunca publicar ni incluirlo en Git. El APK firmado se genera en `../../outputs/` respecto de este proyecto.

## Servidor

`src/routes/safe-conductor-entregas.js` se registra después de la autenticación de conductor y antes del acceso exclusivo de oficina. Todas las consultas verifican empresa, conductor y viaje del usuario autenticado. Registrar una entrega bloquea viaje y orden, usa la misma transacción y auditoría que la oficina y admite reintentos de una entrega ya guardada sin duplicarla.

Pruebas del servidor: `node --test test/safe-conductor-entregas.test.cjs`. Incluyen viaje ajeno, orden ajena, GPS del concesionario, carga, viaje aún programado, entrega propia e idempotencia. El viaje real no se modifica durante estas comprobaciones.

## Alcance de esta versión

Consultar viajes y entregas requiere conexión; no incorpora captura de firma/foto ni confirmación de entregas sin conexión. Los avisos de WhatsApp de Safe siguen pendientes del número propio y la configuración de Meta. Verificada compilación, firma e integridad del APK; instalación, permisos y seguimiento sostenido deben probarse en un dispositivo Android real.

## Mapa y ruteo 1.1.0

Lista compacta de concesionarias y detalle de cada entrega. Google Maps JavaScript interactivo dentro de la APK: marcadores numerados, entregadas en verde, camión con GPS reciente, recorrido y capa de tránsito. Usa la configuración de navegador existente en SEC, sin empaquetar claves reales.

El botón Rutear automáticamente calcula con Google Routes, TRAFFIC_AWARE, solo las entregas pendientes del viaje propio. Mientras el mapa está visible, actualiza tránsito y GPS cada 300000 ms y recalcula el recorrido si se activó el ruteo automático. Al salir del mapa o pasar la aplicación a segundo plano se suspenden estas consultas; al volver actualiza si venció el intervalo. Se conserva el zoom y la posición de la vista al refrescar. No altera asignaciones, salida, stock ni la ruta aprobada por la oficina.

Si no hay GPS reciente, el servidor informa que utiliza el origen planificado; si tampoco existe, solicita completar el origen o esperar GPS. Destinos sin coordenadas se identifican, sin inventar puntos. Límite de 24 entregas por cálculo, protección de solicitudes simultáneas y validación de cambios mientras responde Google.

Pruebas adicionales: node --test mobile-safe-conductor/test/mapa.test.cjs test/safe-conductor-ruteo.test.cjs.
