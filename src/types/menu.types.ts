export const TIPOS_ALERGENO = ["lacteos", "gluten", "mariscos", "frutos_secos", "soya", "huevo", "pescado"] as const;
export const TIPOS_OCASION = ["entrada", "plato_fuerte", "piqueo", "desayuno", "postre", "resaca", "ligero", "contundente"] as const;
export const TEMPERATURAS = ["frío", "caliente", "tibio", "helado", "ambiente"] as const;
export const SABORES = ["salado", "dulce", "ácido", "amargo", "umami"] as const;
export const TEXTURAS = ["crujiente", "cremoso", "líquido", "fibroso", "esponjoso", "gelatinoso", "seco", "jugoso"] as const;
export const TECNICAS = ["frito", "horneado", "parrilla", "brasa", "hervido", "salteado", "crudo", "al_vapor"] as const;
export const ACCIONES = ["agregar", "quitar", "modificar", "modificar_cantidad", "ver_carrito", "confirmar", "cancelar_todo"] as const;
export const INTENCIONES = ["consulta_carta", "info_negocio", "mixta", "saludo_despedida", "gestion_pedido"] as const;
export type TipoAlergeno = typeof TIPOS_ALERGENO[number];
export type EstadoPedido = "en_proceso" | "confirmado" | "cancelado" | "en_cocina" | "entregado";
export interface AdjuntoChat {
    tipo: "documento"; nombre: string; mime_type: "application/pdf"; url: string; tamano_bytes: number;
}
export interface MensajeChat { rol: "user" | "assistant"; contenido: string; created_at?: string; adjuntos?: AdjuntoChat[] }
export interface InfoRestaurante {
    id_restaurante: number; nombre: string; descripcion: string; ciudad: string; direccion: string;
    referencia: string | null; telefono_contacto: string | null; horario_atencion: string;
    metodos_pago: string[]; politica_delivery: string | null; politica_reservas: string | null;
}
export interface Restricciones {
    alergenos_excluidos: TipoAlergeno[]; ingredientes_excluidos: string[];
    solo_vegetariano: boolean; solo_vegano: boolean;
}
export interface AccionItemPedido {
    accion: typeof ACCIONES[number]; nombre_plato?: string; id_item?: string;
    // Contract from fe44eae (funcional): modificar / modificar_cantidad share the same behavior.
    // With notes, cantidad scopes preparation (default 1); without notes it sets the total.
    cantidad?: number; notas?: string | null;
}
export interface InterpretacionCliente extends Restricciones {
    intencion: typeof INTENCIONES[number]; tipo_consulta_carta: "carta_completa" | "catalogo_general" | "busqueda_especifica";
    query_semantico: string; categoria_canonica: string | null; seccion_menu: string | null;
    max_nivel_picante: number | null; min_nivel_picante: number | null;
    precio_minimo: number | null; precio_maximo: number | null; tiempo_maximo_minutos: number | null;
    ocasion: typeof TIPOS_OCASION[number] | null; acciones_pedido: AccionItemPedido[]; razonamiento: string;
    correccion_de?: string | null;
}
export interface PlatoSearchResult {
    id_plato: string; nombre_oficial: string; categoria_canonica: string | null; seccion_menu: string | null;
    precio: string; nivel_picante: number; es_vegetariano: boolean; es_vegano: boolean;
    tiempo_preparacion_minutos: number; temperatura: string; sabores: string[]; texturas: string[];
    tecnicas: string[]; ocasiones: string[]; ingredientes_principales: string[];
    ingredientes_secundarios: string[]; alergenos_presentes: string[]; receta_verificada: boolean;
    similarity: number | null;
}
export interface ItemCarrito {
    id_item: string; id_plato: string; nombre_oficial: string; cantidad: number;
    precio_unitario: number; subtotal: number; notas: string | null;
}
export interface ResumenCarrito {
    id_pedido: string; estado: EstadoPedido; items: ItemCarrito[]; total: number; cantidad_items: number;
}
export interface ResultadoOperacionPedido { accion: typeof ACCIONES[number]; exito: boolean; mensaje: string }
export interface ResultadoGestionPedido { carrito: ResumenCarrito | null; operaciones: ResultadoOperacionPedido[] }
export interface SearchRequestBody { request_id: string; mensaje: string; limit: number; offset: number; session_id?: string; continuation_of?: string }
export interface SearchApiResponse {
    success: true; request_id: string; session_id: string; pedido_original: string;
    respuesta_asistente: string; platos: PlatoSearchResult[]; total_encontrados: number;
    hay_mas: boolean; siguiente_offset: number | null; carrito: ResumenCarrito | null;
    operaciones_pedido: ResultadoOperacionPedido[];
    consulta: InterpretacionCliente | null;
    adjuntos: AdjuntoChat[];
}
