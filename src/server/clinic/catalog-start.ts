import type { CatalogKind } from "@/domain/clinic-agenda";
import { COUNTRIES } from "@/domain/clinic-standards";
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
/** The same, and after `=` the code it has in its standard (domain/clinic-standards.ts). */
const standard = (kind: CatalogKind, text: string): Start[] =>
  lines(kind, text).map((one) => {
    const [name = "", code = one.code] = one.name.split("=");
    return { ...one, name, code };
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
    { id: "first", code: "ROUTINE", name: "Primera consulta", minutes: 30 },
    { id: "follow-up", code: "FOLLOWUP", name: "Control", minutes: 20 },
  ],
  document: () => [
    { id: "national", code: "NI", name: "Cédula de identidad" },
    { id: "passport", code: "PPN", name: "Pasaporte" },
    { id: "visa", code: "VS", name: "Visa" },
    { id: "refugee", code: "REF", name: "Carné de refugiado" },
    { id: "other", code: "U", name: "Otro documento" },
  ],
  relation: () => [
    { id: "mother", code: "MTH", name: "Madre" },
    { id: "father", code: "FTH", name: "Padre" },
    { id: "partner", code: "SIGOTHR", name: "Pareja" },
    { id: "spouse", code: "SPS", name: "Cónyuge" },
    { id: "child", code: "CHILD", name: "Hijo o hija" },
    { id: "sibling", code: "SIB", name: "Hermano o hermana" },
    { id: "guardian", code: "GUARD", name: "Tutor legal" },
    { id: "grandparent", code: "GRPRN", name: "Abuelo o abuela" },
    { id: "uncle-only", code: "UNCLE", name: "Tío" },
    { id: "aunt", code: "AUNT", name: "Tía" },
    { id: "cousin", code: "COUSN", name: "Primo o prima" },
    { id: "stepfather", code: "STPFTH", name: "Padrastro" },
    { id: "stepmother", code: "STPMTH", name: "Madrastra" },
    { id: "relative", code: "FAMMEMB", name: "Pariente" },
    { id: "carer", code: "CAREGIVER", name: "Cuidador o cuidadora" },
    { id: "friend", code: "FRND", name: "Amigo o amiga" },
    { id: "neighbour", code: "NBOR", name: "Vecino o vecina" },
    { id: "none", code: "O", name: "No familiar" },
  ],
  civil: () =>
    standard(
      "civil",
      "Soltero=S|Casado=M|Divorciado=D|Viudo=W|Unido=T|En unión de hecho=T|No registra=UNK",
    ),
  prefix: () => lines("prefix", "Sr.|Sra.|Srta.|Niño|Niña|No definido"),
  suffix: () =>
    lines(
      "suffix",
      "Sin profesión|Dr.|Lcdo.|Ing.|Arq.|Prof.|Mtro.|Tnlg.|T.S.|MSc|MBA|PhD|PhD Honoris Causa|MD|DDS|DVM|Esq.|Jr.|Sr.|Rev.",
    ),
  nationality: () =>
    standard(
      "nationality",
      "Ecuatoriana=EC|Colombiana=CO|Peruana=PE|Cubana=CU|Venezolana=VE|Afgana=AF|Alemana=DE|Árabe|Argentina=AR|Australiana=AU|Belga=BE|Boliviana=BO|Brasileña=BR|Camboyana=KH|Canadiense=CA|Chilena=CL|China=CN|Coreana|Costarricense=CR|Danesa=DK|Dominicana=DO|Egipcia=EG|Española=ES|Estadounidense=US|Estonia=EE|Etíope=ET|Filipina=PH|Finlandesa=FI|Francesa=FR|Galesa=GB|Griega=GR|Guatemalteca=GT|Haitiana=HT|Holandesa=NL|Hondureña=HN|Indonesia=ID|Inglesa=GB|Irlandesa=IE|Israelí=IL|Italiana=IT|Japonesa=JP|Jordana=JO|Laosiana=LA|Letona=LV|Malaya=MY|Marroquí=MA|Mexicana=MX|Nicaragüense=NI|Noruega=NO|Puertorriqueña=PR|Rumana=RO|Rusa=RU|Salvadoreña=SV|Sueca=SE|Suiza=CH|Tailandesa=TH|Taiwanesa=TW|Turca=TR|Ucraniana=UA|Uruguaya=UY|Vietnamita=VN|Otra=OTH",
    ),
  country: () => {
    const names = new Intl.DisplayNames(["es"], { type: "region" });
    return COUNTRIES.map((code) => ({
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
    standard(
      "language",
      "Español=es|Español (Ecuador)=es-EC|Español (Argentina)=es-AR|Español (España)=es-ES|Español (Uruguay)=es-UY|Kichwa=qu-EC|Shuar=jiv|Lengua de señas ecuatoriana=ecs|Inglés=en|Inglés (Estados Unidos)=en-US|Inglés (Gran Bretaña)=en-GB|Inglés (Canadá)=en-CA|Inglés (Australia)=en-AU|Inglés (India)=en-IN|Inglés (Nueva Zelanda)=en-NZ|Inglés (Singapur)=en-SG|Alemán=de|Alemán (Austria)=de-AT|Alemán (Suiza)=de-CH|Árabe=ar|Bengalí=bn|Bosnio=bs|Búlgaro=bg|Checo=cs|Chino=zh|Chino (Hong Kong)=zh-HK|Chino (Singapur)=zh-SG|Chino (Taiwán)=zh-TW|Coreano=ko|Croata=hr|Danés=da|Eslovaco=sk|Esloveno=sl|Estonio=et|Finlandés=fi|Francés=fr|Francés (Bélgica)=fr-BE|Francés (Canadá)=fr-CA|Francés (Suiza)=fr-CH|Frisón=fy|Griego=el|Hindi=hi|Islandés=is|Italiano=it|Italiano (Suiza)=it-CH|Japonés=ja|Letón=lv|Lituano=lt|Neerlandés=nl|Neerlandés (Bélgica)=nl-BE|Noruego=no|Panyabí=pa|Polaco=pl|Portugués=pt|Portugués (Brasil)=pt-BR|Rumano=ro|Ruso=ru|Serbio=sr|Sueco=sv|Telugu=te",
    ),
  religion: () =>
    standard(
      "religion",
      "Ninguna|Iglesia católica romana=1041|Adventista=1001|Agnosticismo=1004|Anglicano=1005|Animismo=1006|Asamblea de Dios=1061|Ateísmo=1007|Babismo y bahaísmo=1008|Bautista=1009|Bon=1010|Budismo mahayana=1029|Budismo theravada=1051|Budismo vajrayana (tibetano)=1054|Budismo zen=1059|Cao Dai=1011|Celticismo=1012|Chamanismo=1044|Ciencia cristiana=1063|Cienciología=1043|Confucianismo=1014|Congregacional=1066|Cristiano (no católico, sin especificar)=1013|Cuáquero=1071|Cuarta vía=1017|Deísmo|Discípulos de Cristo=1067|Ejército de Salvación=1080|Episcopaliano=1069|Espiritismo=1048|Evangelio completo=1072|Gnosticismo=1019|Hermanos=1062|Hinduismo=1020|Humanismo=1021|Iglesia de Cristo=1064|Iglesia de Dios=1065|Iglesia unida de Cristo=1082|Independiente=1022|Islam=1023|Islam chiita=1045|Islam sunita=1049|Jainismo=1024|Judaísmo=1026|Judaísmo mesiánico=1031|Luterano=1028|Metodista=1073|Mitraísmo=1032|Nativo americano=1074|Nazareno=1075|Nueva era=1033|Ocultismo=1035|Ortodoxia=1036|Ortodoxia oriental=1068|Pacto evangélico=1070|Paganismo=1037|Pentecostal=1038|Presbiteriano=1076|Protestante=1077|Protestante, sin denominación=1078|Reformado=1079|Religiones africanas=1002|Religiones afrocaribeñas=1003|Santos de los últimos días=1027|Satanismo=1042|Sijismo=1047|Sintoísmo=1046|Taoísmo=1050|Testigos de Jehová=1025|Unitario universalista=1081|Védica=1055|Vudú=1056|Wicca=1057|Yaohushua=1058|Zoroastrismo=1060|Otra=OTH",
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
    standard(
      "place",
      "Domicilio=PTRES|Comunidad=COMM|Centro educativo=SCHOOL|Lugar de trabajo=WORK|Albergue|Centro de acogida|Calle|Por teléfono o a distancia=VR|Otro=OTH",
    ),
};
