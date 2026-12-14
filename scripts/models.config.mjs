// Modelos 3D prontos usados no trânsito, nos pedestres e nos cachorros (Poly Pizza).
// slots: material do modelo -> cor trocada por instância (o que não aparece aqui fica com a cor original).
export const SLOTS = ['body', 'shirt', 'pants', 'skin', 'hair', 'coat', 'coat2'];
const CC0 = 'CC0 1.0 (domínio público)', CCBY = 'CC-BY 3.0';

const PEOPLE = { kind: 'person', height: 1.72 };
// door: recorte da porta do motorista (lado esquerdo) em metros: [x trás, x frente, y baixo, y cima]
export const MODELS = {
  man: { ...PEOPLE, id: 'HMnuH5geEG', file: '3746be88-6799-4817-929b-6bc067c47caa', title: 'Man', author: 'Quaternius', licence: CC0, prefix: 'Man_', slots: { Shirt: 'shirt', Skin: 'skin', Pants: 'pants', Hair: 'hair' } },
  woman: { ...PEOPLE, height: 1.64, id: 'XqzeZGB7iU', file: '9a6a3e55-23ce-4d5c-89bc-7d3f30307ed0', title: 'Woman in Tank Top', author: 'Quaternius', licence: CC0, prefix: 'Female_', slots: { Shirt: 'shirt', Skin: 'skin', Pants: 'pants', Hair: 'hair', HairBase: 'hair' } },
  dress: { ...PEOPLE, height: 1.64, id: 'zMyPlQXBzq', file: 'a642af96-e239-4c5f-b50d-7661ff51deec', title: 'Woman in Dress', author: 'Quaternius', licence: CC0, prefix: 'Female_', noRide: true, slots: { Dress: 'shirt', Skin: 'skin', Hair: 'hair' } },
  shiba: { kind: 'dog', height: 0.62, id: 'y4wdQpg767', file: 'ba6d0ee3-bcc0-4ef0-9d3c-a3e245b41c77', title: 'Shiba Inu', author: 'Quaternius', licence: CC0, slots: { Main: 'coat', Main_Light: 'coat2' } },
  husky: { kind: 'dog', height: 0.72, id: 'wcWiuEqwzq', file: '611d25c7-430f-4bb5-ab2c-d8f5f3cb9712', title: 'Husky', author: 'Quaternius', licence: CC0, slots: { Material: 'coat', 'Material.001': 'coat2' } },
  sedan: { kind: 'car', length: 4.45, id: 'Cz6yDaUcM9', file: '59a67a6c-490e-472e-bae6-5a4d2541f1c7', title: 'Car', author: 'Quaternius', licence: CC0, door: [-0.2, 0.8, 0.26, 1.15], slots: { Blue: 'body' } },
  hatch: { kind: 'car', length: 3.85, id: 'unqqkULtRU', file: 'd35173c8-6078-4367-8f87-b1f2599f0bb7', title: 'Car', author: 'Quaternius', licence: CC0, door: [-0.14, 0.78, 0.28, 1.24], slots: { LightBlue: 'body' } },
  suv: { kind: 'car', length: 4.2, id: 'xsMtZhBkxL', file: 'e5fbf2ee-5c9e-47d5-8ab6-80cacd463baa', title: 'SUV', author: 'Quaternius', licence: CC0, door: [-0.19, 0.84, 0.36, 1.4], slots: { White: 'body' } },
  pickup: { kind: 'car', length: 4.95, id: 'qn4grQgHm8', file: '4e925a01-dbb8-4aab-848b-221306b835ea', title: 'Pickup Truck', author: 'Quaternius', licence: CC0, door: [-0.19, 0.83, 0.58, 1.7], slots: {} },
  moto: { kind: 'moto', length: 2.05, id: '0lBe-ApqJs4', file: '7d230a92-464a-4d1c-874e-712240e2db20', title: 'Motorcycle', author: 'jeremy', licence: CCBY, slots: { '455A64': 'body' } },
  bike: { kind: 'bike', length: 1.72, id: 'edNZoeH3lVP', file: '22178d10-8db7-435c-ba0b-d894d7fda2a5', title: 'Bike', author: 'Poly by Google', licence: CCBY, slots: {} },
};
