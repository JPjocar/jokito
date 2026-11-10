export const CATEGORIAS_CANONICAS = [
    "entradas",
    "sopas_cremas",
    "platos_fondo",
    "guarniciones",
    "postres",
    "bebidas",
    "bar_cocteles"
] as const;
export type CategoriaCanonica = (typeof CATEGORIAS_CANONICAS)[number];

export const SECCIONES_MENU = [
    "entradas",
    "ceviches",
    "criollos",
    "para_compartir"
] as const;
export type SeccionMenu = (typeof SECCIONES_MENU)[number];

export const TIPOS_ALERGENO = [
    "lacteos",
    "gluten",
    "mariscos",
    "frutos_secos",
    "soya",
    "huevo",
    "pescado"
] as const;
export type TipoAlergeno = (typeof TIPOS_ALERGENO)[number];

export const TIPOS_OCASION = [
    "entrada",
    "plato_fuerte",
    "piqueo",
    "desayuno",
    "postre",
    "resaca",
    "ligero",
    "contundente"
] as const;
export type TipoOcasion = (typeof TIPOS_OCASION)[number];

export interface MensajeChat {
    rol: "user" | "assistant";
    contenido: string;
    created_at?: Date | string;
}

export interface InfoRestaurante {
    id_restaurante: number;
    nombre: string;
    descripcion: string;
    ciudad: string;
    direccion: string;
    referencia: string | null;
    telefono_contacto: string | null;
    horario_atencion: string;
    metodos_pago: string[];
    politica_delivery: string | null;
    politica_reservas: string | null;
}

export interface AccionItemPedido {
    accion: "agregar" | "quitar" | "modificar" | "modificar_cantidad" | "ver_carrito" | "confirmar" | "cancelar_todo";
    nombre_plato?: string;
    cantidad?: number;
    notas?: string | null;
}

export interface InterpretacionCliente {
    intencion: "consulta_carta" | "info_negocio" | "mixta" | "saludo_despedida" | "gestion_pedido";
    tipo_consulta_carta?: "catalogo_general" | "busqueda_especifica" | null;
    query_semantico: string;
    categoria_canonica: CategoriaCanonica | null;
    seccion_menu: SeccionMenu | null;
    alergenos_excluidos: TipoAlergeno[];
    max_nivel_picante: number | null;
    min_nivel_picante: number | null;
    solo_vegetariano: boolean | null;
    solo_vegano: boolean | null;
    precio_minimo: number | null;
    precio_maximo: number | null;
    tiempo_maximo_minutos: number | null;
    ocasion: TipoOcasion | null;
    acciones_pedido?: AccionItemPedido[];
    razonamiento: string;
}

export interface PlatoSearchResult {
    id_plato: string;
    nombre_oficial: string;
    categoria_canonica: string | null;
    seccion_menu: string | null;
    precio: string;
    nivel_picante: number;
    es_vegetariano: boolean;
    es_vegano: boolean;
    tiempo_preparacion_minutos: number;
    temperatura: string;
    sabores: string[];
    texturas: string[];
    tecnicas: string[];
    ocasiones: string[];
    ingredientes_principales: string[] | null;
    ingredientes_secundarios: string[] | null;
    alergenos_presentes: string[] | null;
    similarity: number;
}

export interface ItemCarrito {
    id_item: string;
    id_plato: string;
    nombre_oficial: string;
    cantidad: number;
    precio_unitario: number;
    subtotal: number;
    notas: string | null;
}

export interface ResumenCarrito {
    id_pedido: string;
    estado: "en_proceso" | "confirmado" | "cancelado" | "en_cocina";
    items: ItemCarrito[];
    total: number;
    cantidad_items: number;
    mensaje_operacion?: string;
}

export interface ResultadoOperacionPedido {
    accion: "agregar" | "quitar" | "modificar" | "modificar_cantidad" | "confirmar" | "cancelar_todo" | "ver_carrito";
    exito: boolean;
    nombre_solicitado?: string | undefined;
    plato_oficial?: string | undefined;
    cantidad?: number | undefined;
    notas?: string | null | undefined;
    mensaje: string;
}

export interface ResultadoGestionPedido {
    carrito: ResumenCarrito | null;
    operaciones: ResultadoOperacionPedido[];
}

export interface SearchRequestBody {
    cliente_id?: string;
    session_id?: string;
    mensaje: string;
    limit?: number;
}

export interface SearchApiResponse {
    success: boolean;
    session_id: string;
    es_nueva_sesion: boolean;
    pedido_original: string;
    interpretacion: InterpretacionCliente;
    total_encontrados: number;
    respuesta_asistente: string;
    platos: PlatoSearchResult[];
    carrito?: ResumenCarrito | null;
    operaciones_pedido?: ResultadoOperacionPedido[];
}
