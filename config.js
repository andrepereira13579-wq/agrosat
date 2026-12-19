/* Configuração do AgroSat. Edite aqui depois de criar o servidor-ponte no Cloudflare,
   assim todos os aparelhos (você e seus clientes) já abrem configurados. */
window.AGROSAT_PROXY = 'https://agrosat-ponte.andrepereira13579.workers.dev';   // ex.: 'https://agrosat-ponte.seuusuario.workers.dev'
window.AGROSAT_CONSULTOR = { nome: '', empresa: '', contato: '' };

// KMLs guardados no site (pasta kml/): aparecem para baixar ou cadastrar com um toque.
window.AGROSAT_KMLS = [];   // vazio: nenhum KML fica público no site

// Banco de dados e login (AgroSat comercial). A chave abaixo é a publicável: pode ficar no site,
// quem protege os dados são as regras de acesso do banco.
window.AGROSAT_SUPABASE = {
  url: 'https://ywlwdfvlilsgcxsaftkp.supabase.co',
  key: 'sb_publishable_QLkd3fd9VEeqt7cTrNwcKw_1BX2UCuh'
};
