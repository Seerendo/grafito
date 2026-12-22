/**
 * The emojis to choose from, by group, each with the words it is found by in Spanish and in
 * English. Downloaded only when somebody opens the picker.
 */

type Group = { name: string; icon: string; emojis: { emoji: string; words: string }[] };

const read = (text: string) =>
  text
    .split("|")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [emoji = "", ...words] = item.split(" ");
      return { emoji, words: words.join(" ") };
    });

export const EMOJI_GROUPS: Group[] = [
  {
    name: "Caras",
    icon: "😀",
    emojis:
      read(`😀 sonrisa feliz grin smile|😃 contento feliz happy|😄 alegre risa happy|😁 dientes sonrisa grin|
      😆 carcajada risa laugh|😅 sudor alivio nervioso sweat|🤣 muerto de risa rofl|😂 llorar de risa joy laugh|
      🙂 sonrisa leve slight smile|🙃 del revés ironía upside down|😉 guiño wink|😊 sonrojado blush|😇 ángel inocente angel|
      🥰 enamorado corazones love|😍 ojos de corazón love|🤩 estrellas asombro star|😘 beso kiss|😋 rico delicioso yum|
      😛 lengua tongue|😜 guiño lengua wink|🤪 loco crazy|🤑 dinero money|🤗 abrazo hug|🤭 ups risita oops|🫢 sorpresa mano gasp|
      🤫 silencio quiet|🤔 pensar duda think|🫡 saludo a la orden salute|🤐 callado cremallera zip|🤨 ceja duda suspicious|
      😐 neutral|😑 sin expresión expressionless|😶 sin boca speechless|🫥 invisible dotted|😏 pícaro smirk|😒 fastidio unamused|
      🙄 ojos en blanco eye roll|😬 mueca grimace|😌 aliviado calma relieved|😔 triste pensativo sad|😪 sueño sleepy|
      😴 dormir sleep|😷 mascarilla enfermo mask sick|🤒 fiebre enfermo fever|🤕 herido hurt|🤢 náusea asco sick|🤮 vómito vomit|
      🤧 estornudo resfriado sneeze|🥵 calor hot|🥶 frío cold|🥴 mareado woozy|😵 mareo dizzy|🤯 cabeza explota mind blown|
      🤠 vaquero cowboy|🥳 fiesta celebrar party|😎 genial gafas cool|🤓 listo empollón nerd|🧐 monóculo revisar monocle|
      😕 confuso confused|🫤 indeciso meh|😟 preocupado worried|🙁 triste frown|😮 sorpresa wow surprise|😯 callado hushed|
      😲 asombro astonished|😳 vergüenza flushed|🥺 por favor súplica please|🥹 emocionado lágrimas touched|😦 boquiabierto frown|
      😨 miedo fear|😰 ansiedad anxious|😥 decepción alivio sad|😢 llorar triste cry sad|😭 llanto llorar sob cry|
      😱 grito miedo scream|😖 frustrado confounded|😣 esfuerzo persevere|😞 decepcionado disappointed|😓 sudor cansado sweat|
      😩 agotado weary|😫 cansado tired|🥱 bostezo aburrido yawn|😤 resoplido triumph|😡 enfadado rojo angry|😠 enojado angry|
      🤬 insulto swear|😈 diablo devil|💀 calavera muerto skull|💩 caca poop|🤡 payaso clown|👻 fantasma ghost|👽 alien|🤖 robot`),
  },
  {
    name: "Gestos y personas",
    icon: "👍",
    emojis:
      read(`👍 bien sí aprobado de acuerdo thumbs up yes ok|👎 mal no thumbs down|👌 perfecto ok|🤌 italiano pinched|
      ✌️ paz victoria peace|🤞 suerte dedos cruzados luck|🫰 dedos corazón snap|🤟 te quiero love|🤘 rock|🤙 llámame call me|
      👈 izquierda left|👉 derecha right|👆 arriba up|👇 abajo down|☝️ uno dedo one|👋 hola adiós saludo hello wave bye|
      🤚 mano hand|✋ alto mano stop hand|🖖 spock vulcan|👏 aplauso bravo clap|🙌 celebrar manos hooray|🫶 corazón manos heart|
      👐 manos abiertas open|🤲 palmas palms|🤝 trato acuerdo deal handshake|🙏 gracias por favor thanks please pray|
      ✍️ escribir firmar write|💪 fuerza ánimo strong muscle|👀 ojos mirando viendo eyes look|🧠 cerebro brain|👂 oído escuchar ear|
      👶 bebé baby|🧑 persona person|👩 mujer woman|👨 hombre man|🧓 mayor old|🙋 levantar la mano yo pregunta raise hand|
      🙆 vale ok|🙅 no prohibido no|💁 información info|🤷 no sé encogerse shrug|🤦 facepalm vergüenza|🙇 perdón gracias sorry bow|
      🏃 correr prisa run|🚶 andar caminar walk|💃 bailar dance|🕺 baile dance|👷 obra construcción worker|👮 policía police|
      🕵️ detective investigar|🧑‍💻 informática programar ordenador developer|🧑‍🏫 profesor teacher|🧑‍⚕️ médico doctor|
      🧑‍🍳 cocina cook|👥 grupo personas people|👨‍👩‍👧 familia family`),
  },
  {
    name: "Animales y naturaleza",
    icon: "🌿",
    emojis:
      read(`🐶 perro dog|🐱 gato cat|🐭 ratón mouse|🐰 conejo rabbit|🦊 zorro fox|🐻 oso bear|🐼 panda|🐨 koala|🐯 tigre tiger|
      🦁 león lion|🐮 vaca cow|🐷 cerdo pig|🐸 rana frog|🐵 mono monkey|🙈 no ver mono see no evil|🙉 no oír mono|🙊 no hablar mono|
      🐔 gallina chicken|🐧 pingüino penguin|🐦 pájaro bird|🦉 búho owl|🦄 unicornio unicorn|🐝 abeja bee|🐛 bicho error bug|
      🦋 mariposa butterfly|🐌 caracol lento slow snail|🐢 tortuga lento turtle|🐍 serpiente python snake|🐙 pulpo octopus|
      🐟 pez fish|🐬 delfín dolphin|🐳 ballena docker whale|🐘 elefante elephant|🌵 cactus|🌲 árbol pino tree|🌴 palmera vacaciones palm|
      🌱 brote planta seedling|🌿 hierba hoja herb|🍀 trébol suerte luck clover|🍂 otoño hojas autumn|🌹 rosa rose|🌻 girasol sunflower|
      🌸 flor flower|💐 ramo flores bouquet|🌍 mundo tierra world earth|🌙 luna noche moon night|⭐ estrella star|🌟 estrella brillo star|
      ✨ brillos nuevo sparkles|⚡ rayo rápido energía zap fast|🔥 fuego genial fire hot|☀️ sol sun|⛅ nublado cloud|🌧️ lluvia rain|
      🌈 arcoíris rainbow|❄️ nieve frío snow|💧 gota agua water|🌊 ola mar wave`),
  },
  {
    name: "Comida",
    icon: "🍕",
    emojis:
      read(`🍎 manzana apple|🍌 plátano banana|🍇 uvas grapes|🍓 fresa strawberry|🍉 sandía watermelon|🍊 naranja orange|🍋 limón lemon|
      🍍 piña pineapple|🥭 mango|🥑 aguacate avocado|🍅 tomate tomato|🌽 maíz corn|🥕 zanahoria carrot|🌶️ picante chile spicy|
      🍞 pan bread|🥐 cruasán desayuno croissant|🧀 queso cheese|🥚 huevo egg|🥓 tocino bacon|🍔 hamburguesa burger|🍟 papas fritas fries|
      🍕 pizza|🌭 perrito hot dog|🥪 sándwich sandwich|🌮 taco|🌯 burrito|🥗 ensalada salad|🍝 pasta|🍜 sopa fideos noodles|🍣 sushi|
      🍗 pollo chicken|🍚 arroz rice|🍿 palomitas cine popcorn|🍦 helado ice cream|🍩 dona donut|🍪 galleta cookie|🎂 tarta cumpleaños cake birthday|
      🍰 pastel cake|🍫 chocolate|🍬 caramelo candy|☕ café descanso coffee|🍵 té tea|🧉 mate|🥤 refresco drink|🍺 cerveza beer|
      🍻 brindis cervezas cheers|🥂 brindis champán cheers|🍷 vino wine|🍾 botella celebrar champagne|🍽️ comida comer lunch`),
  },
  {
    name: "Actividades y viajes",
    icon: "🎉",
    emojis:
      read(`🎉 fiesta felicidades celebrar party tada|🎊 confeti confetti|🎈 globo balloon|🎁 regalo gift|🎄 navidad christmas|🎃 halloween|
      🏆 trofeo ganar trophy|🥇 oro primero medal first|🥈 plata second|🥉 bronce third|🏅 medalla medal|⚽ fútbol football soccer|🏀 baloncesto basketball|
      🎾 tenis tennis|🏐 voleibol volleyball|🎮 juego videojuego game|🎲 dado azar dice|🧩 pieza rompecabezas puzzle|🎯 objetivo diana target|
      🎨 arte diseño art|🎬 cine vídeo movie|🎤 micrófono mic|🎧 auriculares música headphones|🎵 música nota music|🎸 guitarra guitar|
      🚗 coche carro car|🚕 taxi|🚌 autobús bus|🚚 camión envío truck delivery|🚜 tractor|🚲 bicicleta bike|🏍️ moto motorcycle|🚆 tren train|
      ✈️ avión viaje plane travel|🚀 cohete lanzar despegar rocket launch ship|🚁 helicóptero helicopter|⛵ barco boat|🚦 semáforo traffic|
      🚧 obras en construcción construction wip|🗺️ mapa map|🏖️ playa vacaciones beach|🏔️ montaña mountain|🏠 casa home|🏢 oficina edificio office|
      🏭 fábrica factory|🏥 hospital|🏫 escuela school|🏦 banco bank|🌉 puente bridge|🏗️ grúa obra construction`),
  },
  {
    name: "Objetos",
    icon: "💡",
    emojis:
      read(`💡 idea bombilla light|📌 chincheta importante pin|📍 lugar ubicación location|📎 clip adjunto attachment|🔗 enlace link|✂️ cortar cut|
      📝 nota escribir note|✏️ lápiz editar pencil edit|🖊️ bolígrafo firmar pen|📄 documento página document|📃 hoja page|📑 marcadores tabs|📊 gráfico barras chart|
      📈 sube crecimiento up chart|📉 baja down chart|📋 lista portapapeles clipboard|📅 calendario fecha calendar|📆 fecha date|🗓️ agenda planner|
      📁 carpeta folder|📂 carpeta abierta folder|🗂️ archivador dividers|🗃️ archivo box|🗑️ papelera borrar trash|📚 libros books|📖 leer libro book|
      📬 correo buzón mail|📧 correo email|✉️ carta sobre letter|📦 paquete caja package|💻 portátil ordenador laptop|🖥️ pantalla computer|⌨️ teclado keyboard|
      🖨️ impresora printer|📱 móvil teléfono phone|☎️ teléfono llamar phone|🔋 batería battery|🔌 enchufe plug|💾 guardar disco save|📷 cámara foto camera|
      🎥 vídeo reunión video|🔍 buscar lupa search|🔒 candado cerrado lock|🔓 abierto unlock|🔑 llave clave key|🛡️ escudo seguridad shield|🔧 arreglar llave fix wrench|
      🔨 martillo hammer|🛠️ herramientas tools|⚙️ ajustes engranaje settings gear|🧪 prueba test experimento|🧹 limpiar escoba clean|⏰ alarma hora alarm|
      ⏳ esperar reloj arena wait|⌛ tiempo time|⏱️ cronómetro stopwatch|🔔 aviso campana bell|🔕 sin avisos mute|📢 anuncio announcement|📣 megáfono megaphone|
      💰 dinero bolsa money|💵 billete dólar cash|💳 tarjeta pago card|🧾 factura recibo receipt invoice|⚖️ legal balanza law|🎓 graduación estudio graduate|
      👑 corona rey crown|💎 diamante gem|👓 gafas glasses|🎒 mochila backpack|💼 maletín trabajo work briefcase|🚪 puerta salir door|🪑 silla chair|💊 pastilla medicina pill`),
  },
  {
    name: "Símbolos",
    icon: "❤️",
    emojis:
      read(`❤️ corazón rojo amor red heart love|🧡 corazón naranja heart|💛 corazón amarillo heart|💚 corazón verde heart|💙 corazón azul heart|💜 corazón morado heart|
      🖤 corazón negro heart|🤍 corazón blanco heart|💔 corazón roto broken|💖 corazón brillante heart|💯 cien perfecto hundred|💥 choque explosión boom|💫 mareo dizzy|
      💬 mensaje comentario chat|💭 pensamiento thought|💤 dormir sleep|✅ hecho listo sí check done|☑️ marcado check|✔️ correcto check|❌ no mal error cross|
      ❎ cruz cross|➕ más plus|➖ menos minus|❓ pregunta duda question|❗ importante exclamación important|‼️ urgente urgent|⁉️ qué what|⚠️ cuidado aviso warning|
      🚫 prohibido forbidden|⛔ alto prohibido stop|🛑 parar stop|🆘 ayuda help sos|🆕 nuevo new|🆗 vale ok|🔴 rojo red|🟠 naranja orange|🟡 amarillo yellow|🟢 verde green|
      🔵 azul blue|🟣 morado purple|⚫ negro black|⚪ blanco white|🔺 sube triángulo up|🔻 baja down|➡️ derecha flecha right|⬅️ izquierda flecha left|⬆️ arriba flecha up|
      ⬇️ abajo flecha down|🔄 repetir actualizar refresh|🔁 repetir repeat|▶️ reproducir play|⏸️ pausa pause|⏹️ detener stop|♻️ reciclar recycle|1️⃣ uno one|2️⃣ dos two|
      3️⃣ tres three|4️⃣ cuatro four|5️⃣ cinco five|🔝 arriba mejor top|🔜 pronto soon|🏁 meta fin finish|🚩 bandera problema red flag|🏳️‍🌈 arcoíris pride`),
  },
];

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** The ones that have every word of the query, in any order. */
export function findEmojis(query: string): string[] {
  const wanted = plain(query).split(/\s+/).filter(Boolean);
  return EMOJI_GROUPS.flatMap((group) =>
    group.emojis
      .filter(({ words }) => {
        const own = plain(words);
        return wanted.every((word) => own.includes(word));
      })
      .map((item) => item.emoji),
  );
}
