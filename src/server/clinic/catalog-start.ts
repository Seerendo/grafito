import type { CatalogKind } from "@/domain/clinic-agenda";
import { CANTONS, PARISHES } from "./ecuador-places";

/**
 * What the catalogues begin with, those of Ecuador. Each one is written in the database the first
 * time an institution asks for it, so a module that is not used takes nothing; it may be changed
 * from then on. Only the server has this.
 */
export type Start = {
  id: string;
  code: string;
  name: string;
  minutes?: number;
  /** What it is in: the province of a canton, the canton of a parish. */
  parent?: string;
};

const lines = (kind: CatalogKind, text: string): Start[] =>
  text
    .split("|")
    .map((name) => name.trim())
    .map((name, at) => {
      const code = String(at + 1).padStart(2, "0");
      return { id: `${kind}-${code}`, code, name };
    });
/** Each with its own code: `101 Name|102 Name`. */
const coded = (kind: CatalogKind, text: string): Start[] =>
  text.split("|").map((line) => {
    const [, code = "", name = ""] = line.trim().match(/^(\S+) (.+)$/s) ?? [];
    return { id: `${kind}-${code}`, code, name: name.trim() };
  });
/** A code begins with that of what it is in. */
const placed = (kind: CatalogKind, parent: CatalogKind, digits: number, text: string): Start[] =>
  coded(kind, text).map((one) => ({ ...one, parent: `${parent}-${one.code.slice(0, digits)}` }));

const COUNTRIES =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW";

const LEVELS = [
  ["1", "Técnico Superior", "Otros títulos profesionales de Técnicos Superiores n.c.p."],
  ["2", "Tecnólogo Superior", "Otros títulos profesionales de Tecnólogos Superiores n.c.p."],
  ["3", "Tercer Nivel", "Otros títulos profesionales de Tercer Nivel n.c.p."],
  ["4", "Especialista", "Otros títulos profesionales de Especialistas n.c.p."],
  ["5", "Magíster", "Otros títulos profesionales de Magíster n.c.p."],
  ["6", "Doctor", "Otros títulos profesionales de Doctor n.c.p."],
] as const;
const FIELDS = [
  "Educación",
  "Artes y Humanidades",
  "Ciencias Sociales, Periodismo, Información y Derecho",
  "Administración",
  "Ciencias Naturales, Matemáticas y Estadística",
  "Tecnologías de la Información y la Comunicación (TIC)",
  "Ingeniería, Industria y Construcción",
  "Agricultura, Silvicultura, Pesca y Veterinaria",
  "Salud y Bienestar",
  "Servicios",
];

export const CATALOG_START: Partial<Record<CatalogKind, () => Start[]>> = {
  visit: () => [
    { id: "first", code: "PRI", name: "Primera consulta", minutes: 30 },
    { id: "follow-up", code: "SUB", name: "Control", minutes: 20 },
  ],
  document: () => [
    { id: "national", code: "CED", name: "Cédula de identidad" },
    { id: "passport", code: "PAS", name: "Pasaporte" },
    { id: "visa", code: "VIS", name: "Visa" },
    { id: "refugee", code: "REF", name: "Carné de refugiado" },
    { id: "other", code: "OTR", name: "Otro documento" },
  ],
  relation: () => [
    { id: "mother", code: "MAD", name: "Madre" },
    { id: "father", code: "PAD", name: "Padre" },
    { id: "partner", code: "PAR", name: "Pareja" },
    { id: "child", code: "HIJ", name: "Hijo o hija" },
    { id: "sibling", code: "HER", name: "Hermano o hermana" },
    { id: "guardian", code: "TUT", name: "Tutor legal" },
    { id: "grandparent", code: "ABU", name: "Abuelo o abuela" },
    { id: "uncle", code: "TIO", name: "Tío o tía" },
    { id: "cousin", code: "PRI", name: "Primo o prima" },
    { id: "stepfather", code: "PDR", name: "Padrastro" },
    { id: "stepmother", code: "MDR", name: "Madrastra" },
    { id: "relative", code: "FAM", name: "Pariente" },
    { id: "carer", code: "CUI", name: "Cuidador o cuidadora" },
    { id: "none", code: "NOF", name: "No familiar" },
  ],
  civil: () =>
    lines("civil", "Soltero|Casado|Divorciado|Viudo|Unido|En unión de hecho|No registra"),
  prefix: () => lines("prefix", "Sr.|Sra.|Srta.|Niño|Niña|No definido"),
  suffix: () =>
    lines(
      "suffix",
      "Sin profesión|Dr.|Lcdo.|Ing.|Arq.|Prof.|Mtro.|Tnlg.|T.S.|MSc|MBA|PhD|PhD Honoris Causa|MD|DDS|DVM|Esq.|Jr.|Sr.|Rev.",
    ),
  nationality: () =>
    lines(
      "nationality",
      "Ecuatoriana|Colombiana|Peruana|Cubana|Venezolana|Afgana|Alemana|Árabe|Argentina|Australiana|Belga|Boliviana|Brasileña|Camboyana|Canadiense|Chilena|China|Coreana|Costarricense|Danesa|Dominicana|Egipcia|Española|Estadounidense|Estonia|Etíope|Filipina|Finlandesa|Francesa|Galesa|Griega|Guatemalteca|Haitiana|Holandesa|Hondureña|Indonesia|Inglesa|Irlandesa|Israelí|Italiana|Japonesa|Jordana|Laosiana|Letona|Malaya|Marroquí|Mexicana|Nicaragüense|Noruega|Puertorriqueña|Rumana|Rusa|Salvadoreña|Sueca|Suiza|Tailandesa|Taiwanesa|Turca|Ucraniana|Uruguaya|Vietnamita|Otra",
    ),
  country: () => {
    const names = new Intl.DisplayNames(["es"], { type: "region" });
    return COUNTRIES.split(" ").map((code) => ({
      id: `country-${code}`,
      code,
      name: names.of(code) ?? code,
    }));
  },
  province: () =>
    coded(
      "province",
      "01 Azuay|02 Bolívar|03 Cañar|04 Carchi|05 Cotopaxi|06 Chimborazo|07 El Oro|08 Esmeraldas|09 Guayas|10 Imbabura|11 Loja|12 Los Ríos|13 Manabí|14 Morona Santiago|15 Napo|16 Pastaza|17 Pichincha|18 Tungurahua|19 Zamora Chinchipe|20 Galápagos|21 Sucumbíos|22 Orellana|23 Santo Domingo de los Tsáchilas|24 Santa Elena",
    ),
  canton: () => placed("canton", "province", 2, CANTONS),
  parish: () => placed("parish", "canton", 4, PARISHES),
  stay: () => lines("stay", "Trabajo|Salud|Turismo|Estudios|Refugiado"),
  ethnicity: () =>
    lines(
      "ethnicity",
      "Indígena|Afroecuatoriano/a o afrodescendiente|Negro/a|Mulato/a|Montubio/a|Mestizo/a|Blanco/a|Otra|No sabe o no responde",
    ),
  people: () =>
    lines(
      "people",
      "Kichwa|Achuar|Andoa|Awá|Cofán|Chachi|Épera|Secoya|Shuar|Shiwiar|Siona|Tsáchila|Waorani|Zápara|Manta|Huancavilca|No sabe o no responde",
    ),
  kichwa: () =>
    lines(
      "kichwa",
      "Chibuleo|Huancavilca|Karanki|Kañari|Kayambi|Kichwa amazónico|Kisapincha|Kitukara|Manta|Natabuela|Otavalo|Paltas|Panzaleo|Pasto|Puruhá|Salasaka|Saraguro|Tomabela|Waranka",
    ),
  schooling: () =>
    lines(
      "schooling",
      "Ninguno|Inicial|Educación básica (preparatoria)|Educación básica (elemental y media)|Educación básica (superior)|Educación básica de jóvenes y adultos|Bachillerato|Superior: técnico superior|Superior: tercer nivel, grado|Superior: cuarto nivel, posgrado",
    ),
  schooled: () => lines("schooled", "Cursando|Completa|Incompleta|Ninguna"),
  occupation: () =>
    lines(
      "occupation",
      "Ninguna|Estudiante|Quehaceres domésticos|Agricultura y cultivos para el mercado|Artesanía|Asistencia de ventas en tiendas y almacenes|Auxiliar de maestros|Ayudante de cocina|Ayudante de preparación de alimentos|Barrendero y afines|Camarero|Camarero de barra|Camarero de mesas|Chef|Clasificación de desechos|Cocina|Cocina de comidas rápidas|Comercio en tiendas|Conserjería|Costura, bordado y afines|Cuidado de animales|Demostración en tiendas|Empaque manual|Ventanilla de información|Expendio en gasolineras|Lavado a mano de vehículos, ventanas y ropa|Limpieza y asistencia|Limpieza de oficinas, hoteles y otros establecimientos|Limpieza doméstica|Mensajería, mandados y reparto|Oficinista|Operación de máquinas de coser|Operación de máquinas de preparación de fibras, hilado y devanado|Operación de máquinas de tratamiento de pieles y cueros|Operación de máquinas lavarropas|Operación de máquinas para productos de papel|Operación de máquinas para productos textiles y de cuero|Operación de máquinas para calzado y afines|Operación de telares y otras máquinas tejedoras|Peluquería, tratamiento de belleza y afines|Profesional de nivel medio en actividades culturales y artísticas|Otro profesional|Otra actividad",
    ),
  profession: () =>
    LEVELS.flatMap(([level, title, others]) =>
      [
        ...FIELDS.map((field, at) => ({
          code: `${level}${String(at + 1).padStart(2, "0")}`,
          name: `${title} en ${field}`,
        })),
        { code: `${level}99`, name: others },
      ].map((one) => ({ ...one, id: `profession-${one.code}` })),
    ),
  employer: () => lines("employer", "Pública|Privada|Independiente|Ninguna"),
  insurance: () =>
    lines(
      "insurance",
      "No aporta|IESS, afiliado al seguro general|IESS, afiliado al seguro general a tiempo completo|IESS, afiliado al seguro general a tiempo parcial|IESS, afiliado al seguro campesino|IESS, afiliado voluntario|IESS, beneficiario de montepío|IESS, dependiente por extensión de cobertura del seguro general|IESS, dependiente por extensión de cobertura de pensionista|IESS, dependiente hijo menor de 18 años de afiliado al seguro general|IESS, jubilado del sistema de pensiones|IESS, jubilado de riesgos del trabajo|IESS, jubilado con mejora de retiro policial y militar|IESS, pensionista|IESS, trabajo no remunerado del hogar|IESS, tipo de afiliación no definido|Seguro ISSFA|Seguro ISSPOL|FF. AA. o ISSPOL, personal en servicio activo|FF. AA. o ISSPOL, personal en servicio pasivo|FF. AA. o ISSPOL, montepío|FF. AA. o ISSPOL, aspirante|FF. AA., cónyuge de servicio activo|FF. AA., cónyuge de servicio pasivo|FF. AA., conscripto|FF. AA., personal agregado|FF. AA., cónyuge y dependiente de agregado|Seguro privado|Seguro indirecto|Tipo de afiliación desconocido",
    ),
  language: () =>
    lines(
      "language",
      "Español|Español (Ecuador)|Español (Argentina)|Español (España)|Español (Uruguay)|Kichwa|Shuar|Lengua de señas ecuatoriana|Inglés|Inglés (Estados Unidos)|Inglés (Gran Bretaña)|Inglés (Canadá)|Inglés (Australia)|Inglés (India)|Inglés (Nueva Zelanda)|Inglés (Singapur)|Alemán|Alemán (Austria)|Alemán (Suiza)|Árabe|Bengalí|Bosnio|Búlgaro|Checo|Chino|Chino (Hong Kong)|Chino (Singapur)|Chino (Taiwán)|Coreano|Croata|Danés|Eslovaco|Esloveno|Estonio|Finlandés|Francés|Francés (Bélgica)|Francés (Canadá)|Francés (Suiza)|Frisón|Griego|Hindi|Islandés|Italiano|Italiano (Suiza)|Japonés|Letón|Lituano|Neerlandés|Neerlandés (Bélgica)|Noruego|Panyabí|Polaco|Portugués|Portugués (Brasil)|Rumano|Ruso|Serbio|Sueco|Telugu",
    ),
  religion: () =>
    lines(
      "religion",
      "Ninguna|Iglesia católica romana|Adventista|Agnosticismo|Anglicano|Animismo|Asamblea de Dios|Ateísmo|Babismo y bahaísmo|Bautista|Bon|Budismo mahayana|Budismo theravada|Budismo vajrayana (tibetano)|Budismo zen|Cao Dai|Celticismo|Chamanismo|Ciencia cristiana|Cienciología|Confucianismo|Congregacional|Cristiano (no católico, sin especificar)|Cuáquero|Cuarta vía|Deísmo|Discípulos de Cristo|Ejército de Salvación|Episcopaliano|Espiritismo|Evangelio completo|Gnosticismo|Hermanos|Hinduismo|Humanismo|Iglesia de Cristo|Iglesia de Dios|Iglesia unida de Cristo|Independiente|Islam|Islam chiita|Islam sunita|Jainismo|Judaísmo|Judaísmo mesiánico|Luterano|Metodista|Mitraísmo|Nativo americano|Nazareno|Nueva era|Ocultismo|Ortodoxia|Ortodoxia oriental|Pacto evangélico|Paganismo|Pentecostal|Presbiteriano|Protestante|Protestante, sin denominación|Reformado|Religiones africanas|Religiones afrocaribeñas|Santos de los últimos días|Satanismo|Sijismo|Sintoísmo|Taoísmo|Testigos de Jehová|Unitario universalista|Védica|Vudú|Wicca|Yaohushua|Zoroastrismo|Otra",
    ),
  benefit: () =>
    lines(
      "benefit",
      "Ninguno|Desarrollo Humano|Joaquín Gallegos Lara|Bono 1000 días|Componente variable|Pensión mis mejores años|Pensión toda una vida|Femicidio",
    ),
  advice: () =>
    lines(
      "advice",
      "Beber agua a lo largo del día|Comer frutas y verduras cada día|Reducir la sal|Reducir el azúcar y las bebidas azucaradas|Hacer actividad física con regularidad|Dormir las horas suficientes|No fumar|Evitar el alcohol|Lavarse las manos con frecuencia|Cuidar la higiene bucal|Acudir a los controles|Acudir a urgencias si empeora",
    ),
  procedure: () =>
    lines(
      "procedure",
      "Medicación por vía oral|Inyección intradérmica|Inyección subcutánea|Inyección intramuscular|Inyección intravenosa|Extracción de sangre|Control de glucosa capilar|Curación de una herida|Retiro de puntos|Nebulización|Cambio de sonda|Consejería",
    ),
  contraceptive: () =>
    lines(
      "contraceptive",
      "Píldora combinada|Píldora de solo progestágeno|Inyectable|Preservativo masculino|Preservativo femenino|Anticoncepción de emergencia",
    ),
  care: () =>
    lines(
      "care",
      "Consulta general|Control|Control de niño sano|Atención del adolescente|Atención del adulto mayor|Control del embarazo|Control después del parto|Planificación familiar|Salud sexual y reproductiva|Enfermedad crónica|Cuidados paliativos|Certificado o informe",
    ),
  place: () =>
    lines(
      "place",
      "Domicilio|Comunidad|Centro educativo|Lugar de trabajo|Albergue|Centro de acogida|Calle|Por teléfono o a distancia|Otro",
    ),
};
