import docx
import os

filename = "Formato_Entrega_TA1_Herramientas_Desarrollo_Profesional_TIC_UTP.docx"

if not os.path.exists(filename):
    print(f"Error: {filename} not found.")
    exit(1)

doc = docx.Document(filename)

print(f"=== REVISIÓN DE ESTRUCTURA GENERAL DE: {filename} ===")
print(f"Total de párrafos: {len(doc.paragraphs)}")
print(f"Total de tablas: {len(doc.tables)}")
print(f"Total de secciones: {len(doc.sections)}")

with open("formato_inspeccion.txt", "w", encoding="utf-8") as out:
    out.write(f"=== PÁRRAFOS DEL DOCUMENTO ({len(doc.paragraphs)}) ===\n")
    for idx, p in enumerate(doc.paragraphs):
        text = p.text.strip()
        if text:
            out.write(f"[{idx}] (Estilo: {p.style.name}): {text}\n")
            
    out.write(f"\n=== TABLAS DEL DOCUMENTO ({len(doc.tables)}) ===\n")
    for t_idx, table in enumerate(doc.tables):
        out.write(f"\n--- TABLA {t_idx+1} ({len(table.rows)} filas x {len(table.columns)} columnas) ---\n")
        for r_idx, row in enumerate(table.rows):
            row_texts = [cell.text.strip().replace('\n', ' ') for cell in row.cells]
            # remove duplicates if merged
            unique_texts = []
            for rt in row_texts:
                if not unique_texts or rt != unique_texts[-1]:
                    unique_texts.append(rt)
            out.write(f"  Fila {r_idx+1}: {' | '.join(unique_texts)}\n")

print("Inspección guardada en formato_inspeccion.txt")
