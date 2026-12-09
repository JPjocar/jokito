const categorias = ["sopa", "entrada"] as const;
type Category = (typeof categorias)[number];

interface Response<T = string>{
    content: T
}

type coordenadas = [number, number]

const coor1: coordenadas = [10, 20]

interface usuario{
    name: string,
    edad: number,
    location: [number, number]
}

type usuario2 = {
    name: string,
    edad: number,
    location: [number, number]
}