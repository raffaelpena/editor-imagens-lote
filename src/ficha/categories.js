// Árvore fixa de categorias de e-commerce pet e classificador determinístico

export const PET_CATEGORIES = Object.freeze([
  'Bebidas > Chás',
  'Bebidas > Energéticos',
  'Bebidas > Outras bebidas',
  // Cães
  'Cães > Rações > Ração Seca',
  'Cães > Rações > Ração Úmida',
  'Cães > Petiscos e Ossinhos',
  'Cães > Higiene > Tapetes e Fraldas',
  'Cães > Higiene > Banho e Limpeza',
  'Cães > Acessórios e Brinquedos',
  'Cães > Farmácia e Cuidados',

  // Gatos
  'Gatos > Rações > Ração Seca',
  'Gatos > Rações > Ração Úmida',
  'Gatos > Petiscos e Ossinhos',
  'Gatos > Higiene > Areias e Granulados Sanitários',
  'Gatos > Higiene > Banho e Limpeza',
  'Gatos > Acessórios e Brinquedos',
  'Gatos > Farmácia e Cuidados',

  // Aves
  'Aves > Sementes e Alimentos',
  'Aves > Acessórios e Brinquedos',
  'Aves > Farmácia e Cuidados',

  // Roedores
  'Roedores > Rações > Ração Seca',
  'Roedores > Higiene > Areias e Granulados Sanitários',
  'Roedores > Acessórios e Brinquedos',
  'Roedores > Farmácia e Cuidados',

  // Peixes
  'Peixes > Alimentos e Rações',
  'Peixes > Acessórios e Brinquedos',
  'Peixes > Farmácia e Cuidados',
]);

const CATEGORY_SET = new Set(PET_CATEGORIES);

export function isValidCategory(cat) {
  return CATEGORY_SET.has(cat);
}

function norm(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Sugere uma categoria da árvore fixa a partir da descrição ERP / título do produto.
 */
export function suggestCategory(text) {
  const s = norm(text);

  // Espécie
  const isGato = /\b(gato|gatos|cat|cats|felin|whiskas|friskies|fancy\s*feast|cat\s*chow|tidy\s*cat|pipicat|kelcat|churu)\b/.test(s);
  const isCao = /\b(cao|caes|dog|dogs|cachorro|canin|dog\s*chow|pedigree|kanina|tutano|beneful)\b/.test(s);
  const isAve = /\b(ave|aves|passaro|calopsita|periquito|papagaio|canario|trinca|coleiro|alpiste|painco|girassol)\b/.test(s);
  const isRoedor = /\b(roedor|roedores|hamster|porquinho|chinchila|coelho|gerbil|maravalha|serragem)\b/.test(s);
  const isPeixe = /\b(peixe|peixes|aquario|betta|kinguios|carpa|tetra|alcon|poytara)\b/.test(s);

  // Tipo de produto
  const isAreia = /\b(areia|granulado|silica|pipicat|tidy\s*cat|kelcat|higienica|sanitario|sanitaria)\b/.test(s);
  const isTapete = /\b(tapete|fralda|educador\s+sanitario)\b/.test(s);
  const isBanho = /\b(shampoo|condicionador|sabonete|perfume|colonia|lenco|limpa\s+patas|desinfetante|eliminador\s+de\s+odores)\b/.test(s);
  const isFarmacia = /\b(antipulga|carrapato|vermifugo|suplemento|vitamina|pomada|colirio|otologico|medicamento|remedio|simparic|bravecto|nexgard|frontline|drontal)\b/.test(s);
  const isPetisco = /\b(petisco|biscoito|snack|bifinho|ossinho|osso|palito|dentalife|carinhos|dreamies|churu|pate\s+petisco|snacks)\b/.test(s);
  const isUmida = /\b(sache|saches|pate|umida|umido|lata|molho|geleia|mousse|tirinhas|pedacos\s+ao\s+molho|fancy\s*feast)\b/.test(s);
  const isAcessorio = /\b(brinquedo|coleira|guia|peitoral|comedouro|bebedouro|cama|arranhador|caixa\s+de\s+transporte|rasqueadeira|escova)\b/.test(s);

  if (isAve) {
    if (isFarmacia) return 'Aves > Farmácia e Cuidados';
    if (isAcessorio) return 'Aves > Acessórios e Brinquedos';
    return 'Aves > Sementes e Alimentos';
  }
  if (isRoedor) {
    if (isAreia || /\b(maravalha|serragem)\b/.test(s)) return 'Roedores > Higiene > Areias e Granulados Sanitários';
    if (isFarmacia) return 'Roedores > Farmácia e Cuidados';
    if (isAcessorio) return 'Roedores > Acessórios e Brinquedos';
    return 'Roedores > Rações > Ração Seca';
  }
  if (isPeixe) {
    if (isFarmacia) return 'Peixes > Farmácia e Cuidados';
    if (isAcessorio) return 'Peixes > Acessórios e Brinquedos';
    return 'Peixes > Alimentos e Rações';
  }

  // Gatos vs Cães (se ambos ou nenhum, checar pistas de produto)
  const species = isGato && !isCao ? 'Gatos' : isCao && !isGato ? 'Cães' : isAreia ? 'Gatos' : 'Cães';

  if (isAreia && species === 'Gatos') return 'Gatos > Higiene > Areias e Granulados Sanitários';
  if (isTapete && species === 'Cães') return 'Cães > Higiene > Tapetes e Fraldas';
  if (isBanho) return `${species} > Higiene > Banho e Limpeza`;
  if (isFarmacia) return `${species} > Farmácia e Cuidados`;
  if (isAcessorio) return `${species} > Acessórios e Brinquedos`;
  if (isPetisco) return `${species} > Petiscos e Ossinhos`;
  if (isUmida) return `${species} > Rações > Ração Úmida`;
  return `${species} > Rações > Ração Seca`;
}
