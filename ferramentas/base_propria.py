#!/usr/bin/env python3
"""AgroSat — base própria (espelho) de CAR, SIGEF e embargos do IBAMA.

Os sites do governo caem com frequência (o SICAR passou dias com erro 520). Para o
relatório continuar funcionando, este script (rodado pelo GitHub Actions toda semana)
baixa as três bases de um estado e grava uma cópia em blocos de 0,25°, no mesmo
formato que o app já usa para o crédito rural (data/sicor). O GitHub Actions envia
os blocos para o Cloudflare R2 e o servidor-ponte os entrega ao app em /base/...

  CAR    → cópia nacional do CAR publicada pelo IBAMA (PAMGIA), só imóveis ativos
  SIGEF  → base nacional do SIGEF (Infra S.A.)
  emb    → embargos do IBAMA (PAMGIA)

Saída (pasta BASE_SAIDA, padrão ./saida_base):
  <UF>/meta.json                    data de geração, carga e blocos de cada tema
  <UF>/<tema>/t/<ix>_<iy>.json      feições do bloco (ix = floor(lon/0,25), iy = floor(lat/0,25))
  <UF>/car/mun/<cód. IBGE>.json     código do CAR → blocos (busca pelo número do CAR)

Se um tema falhar ou vier bem menor que na semana anterior (BASE_ANTERIOR = URL do
meta.json publicado), ele NÃO é gravado: o workflow mantém o que já está no R2.

Só biblioteca padrão do Python. Uso:
  python3 ferramentas/base_propria.py                  (estados de BASE_UFS, padrão MA)
  BASE_UFS=MA BASE_TEMAS=emb python3 ferramentas/base_propria.py
"""
import json, math, os, re, sys, time, urllib.parse, urllib.request
from datetime import datetime, timezone

UA = 'Mozilla/5.0 (X11; Linux x86_64) AgroSat-base/1.0'
PONTE = os.environ.get('BASE_PONTE', 'https://agrosat-ponte.andrepereira13579.workers.dev')
SAIDA = os.environ.get('BASE_SAIDA', 'saida_base')
TILE = 0.25
QUEDA_MAX = 0.8          # se vier menos de 80% do total da semana anterior, não substitui

UF_BBOX = {  # oeste, sul, leste, norte (com folga)
    'MA': (-48.9, -10.4, -41.6, -0.9),
    'PI': (-45.1, -10.95, -40.3, -2.7),
    'TO': (-50.8, -13.5, -45.6, -5.1),
    'PA': (-58.95, -9.9, -46.0, 2.65),
}
ARC_CAR = ('https://pamgia.ibama.gov.br/server/rest/services/CAR_NACIONAL/'
           + urllib.parse.quote('Cadastro_Ambiental_Rural__Área_Imóvel_', safe='') + '/FeatureServer')
CAR_CAMADA = {'TO': 0, 'SP': 1, 'SE': 2, 'SC': 3, 'RS': 4, 'RR': 5, 'RO': 6, 'RN': 7, 'RJ': 8, 'PR': 9, 'PI': 10, 'PE': 11,
              'PB': 12, 'PA': 13, 'MT': 14, 'MS': 15, 'MG': 16, 'MA': 17, 'GO': 18, 'ES': 19, 'DF': 20, 'CE': 21, 'BA': 22,
              'AP': 23, 'AM': 24, 'AL': 25, 'AC': 26}
ARC_SIGEF = 'https://geo.infrasa.gov.br/server/rest/services/Hosted/Sigef_Brasil/FeatureServer/0'
ARC_EMBARGO = 'https://pamgia.ibama.gov.br/server/rest/services/01_Publicacoes_Bases/adm_embargos_ibama_a/MapServer/0'


def data_iso(ms):
    if ms in (None, ''):
        return None
    try:
        return datetime.fromtimestamp(int(ms) / 1000, timezone.utc).strftime('%Y-%m-%d')
    except (ValueError, OverflowError, OSError):
        return None


# ---- temas: de onde vem, que campos guardar (só os que o app usa; nada de CPF/CNPJ) ----
def car_props(a):
    if a.get('flg_ativo') != 't':
        return None
    return {'cod_imovel': a.get('cod_imovel'), 'status_imovel': a.get('ind_status_imovel'), 'tipo_imovel': a.get('ind_tipo_imovel'),
            'area': a.get('num_area_imovel'), 'm_fiscal': a.get('num_modulo_fiscal'), 'mod_fiscal': a.get('num_modulo_fiscal'),
            'municipio': a.get('nom_municipio'), 'uf': a.get('cod_uf'), 'dat_criacao': data_iso(a.get('dat_criacao')),
            'dat_atualizacao': data_iso(a.get('dat_atualizacao')), '_fonte': 'base'}


def sigef_props(a):
    return {k: a.get(k) for k in ('parcela_co', 'codigo_imo', 'nome_area', 'situacao_i', 'status', 'registro_m', 'municipio_', 'uf_id')} | \
        {'data_aprov': data_iso(a.get('data_aprov')), '_tema': 'SIGEF'}


def emb_props(a):
    p = {k: a.get(k) for k in ('num_tad', 'seq_tad', 'serie_tad', 'municipio', 'uf', 'nome_imovel', 'des_infracao', 'des_tad',
                               'qtd_area_embargada', 'qtd_area_desmatada', 'num_auto_infracao', 'num_processo', 'des_tipo_bioma')}
    p['dat_embargo'] = data_iso(a.get('dat_embargo'))
    p['dat_ult_alteracao'] = data_iso(a.get('dat_ult_alteracao'))
    return p


TEMAS = {
    'car': {'nome': 'CAR (cópia do IBAMA)', 'url': lambda uf: f'{ARC_CAR}/{CAR_CAMADA[uf]}', 'espacial': False,
            'campos': 'cod_imovel,ind_status_imovel,ind_tipo_imovel,num_area_imovel,num_modulo_fiscal,nom_municipio,'
                      'idt_municipio,cod_uf,dat_criacao,dat_atualizacao,flg_ativo,dt_carga', 'props': car_props},
    'sigef': {'nome': 'SIGEF (Infra S.A.)', 'url': lambda uf: ARC_SIGEF, 'espacial': True, 'campos': '*', 'props': sigef_props},
    'emb': {'nome': 'Embargos IBAMA (PAMGIA)', 'url': lambda uf: ARC_EMBARGO, 'espacial': True, 'campos': '*', 'props': emb_props},
}


# ---- rede: direto e, se o órgão recusar a máquina do GitHub, pelo servidor-ponte ----
_via_ponte = os.environ.get('BASE_VIA_PONTE') == '1'


def baixar_json(url, tentativas=5):
    global _via_ponte
    erro = None
    for t in range(tentativas):
        alvo = f'{PONTE}/?url={urllib.parse.quote(url, safe="")}' if _via_ponte else url
        try:
            req = urllib.request.Request(alvo, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=240) as r:
                j = json.loads(r.read().decode('utf-8'))
            if isinstance(j, dict) and j.get('error'):
                raise RuntimeError(f"o serviço respondeu erro: {j['error'].get('message')}")
            return j
        except Exception as e:  # noqa: BLE001 — qualquer falha de rede ou do serviço: tenta de novo
            erro = e
            if not _via_ponte and t >= 1:
                print(f'  direto falhou ({e}); passando a usar o servidor-ponte', flush=True)
                _via_ponte = True
            time.sleep(min(60, 5 * (t + 1)))
    raise RuntimeError(f'não consegui baixar depois de {tentativas} tentativas: {erro}')


def esri_rings_para_geom(g):
    """Anéis do ArcGIS → Polygon/MultiPolygon do GeoJSON (externo em sentido horário inicia polígono)."""
    rings = g.get('rings') if g else None
    if not rings:
        return None

    def area(r):
        return sum((r[k][0] - r[i][0]) * (r[k][1] + r[i][1]) for i, k in ((i, i - 1) for i in range(len(r)))) / 2

    polys = []
    for r in rings:
        r = [[round(x, 6), round(y, 6)] for x, y, *_ in r]
        if area(r) < 0 or not polys:
            polys.append([r])
        else:
            polys[-1].append(r)
    return {'type': 'Polygon', 'coordinates': polys[0]} if len(polys) == 1 else {'type': 'MultiPolygon', 'coordinates': polys}


def baixar_tema(uf, tk):
    """Pega a lista de IDs (uma chamada rápida) e baixa em lotes de IDs: a busca por faixa ou deslocamento
    leva ~150 s por página no servidor do IBAMA; por lista de IDs, 1.000 registros saem em ~1,5 s."""
    T = TEMAS[tk]
    url = T['url'](uf)
    w, s, e, n = UF_BBOX[uf]
    geo = urllib.parse.quote(json.dumps({'xmin': w, 'ymin': s, 'xmax': e, 'ymax': n, 'spatialReference': {'wkid': 4326}}))
    esp = f'&geometry={geo}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects' if T['espacial'] else ''
    j = baixar_json(f'{url}/query?where=1%3D1{esp}&returnIdsOnly=true&f=json')
    ids, campo_id = sorted(j.get('objectIds') or []), j.get('objectIdFieldName') or 'objectid'
    print(f'[{uf} {tk}] {len(ids)} registros no serviço', flush=True)
    if not ids:
        raise RuntimeError('o serviço não devolveu nenhum registro')
    campos = T['campos'] if T['campos'] == '*' else f"{campo_id},{T['campos']}"
    feats, carga, lote, i = [], None, 1000, 0
    while i < len(ids):
        parte = ids[i:i + lote]
        q = (f'{url}/query?objectIds={",".join(map(str, parte))}&outFields={campos}'
             f'&returnGeometry=true&outSR=4326&geometryPrecision=6&f=json')
        try:
            fs = baixar_json(q).get('features') or []
        except RuntimeError:
            if lote > 100:
                lote //= 2
                print(f'  diminuindo o lote para {lote}', flush=True)
                continue
            raise
        for f in fs:
            a = f.get('attributes') or {}
            if tk == 'car' and a.get('dt_carga') and (carga is None or a['dt_carga'] > carga):
                carga = a['dt_carga']
            p = T['props'](a)
            g = esri_rings_para_geom(f.get('geometry'))
            if p is None or g is None:
                continue
            if tk == 'car':
                p['_mun'] = a.get('idt_municipio')
            feats.append({'p': p, 'g': g})
        i += len(parte)
        if (i // len(parte)) % 20 == 0 or i >= len(ids):
            print(f'  … {i}/{len(ids)} lidos, {len(feats)} guardados', flush=True)
    return feats, len(ids), data_iso(carga)


def bbox_geom(g):
    xs, ys = [], []
    for poly in ([g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']):
        for r in poly:
            for x, y in r:
                xs.append(x)
                ys.append(y)
    return min(xs), min(ys), max(xs), max(ys)


def gravar_tema(uf, tk, feats):
    pasta = os.path.join(SAIDA, uf, tk)
    os.makedirs(os.path.join(pasta, 't'), exist_ok=True)
    blocos, mun = {}, {}
    for f in feats:
        x0, y0, x1, y1 = bbox_geom(f['g'])
        ks = [f'{ix}_{iy}' for ix in range(math.floor(x0 / TILE), math.floor(x1 / TILE) + 1)
              for iy in range(math.floor(y0 / TILE), math.floor(y1 / TILE) + 1)]
        mcod = f['p'].pop('_mun', None)
        for k in ks:
            blocos.setdefault(k, []).append([f['p'], f['g']])
        if tk == 'car' and f['p'].get('cod_imovel'):
            m = mcod or (re.match(r'^[A-Z]{2}-(\d{7})-', f['p']['cod_imovel']) or [None, None])[1]
            if m:
                mun.setdefault(str(m), {})[f['p']['cod_imovel']] = ks
    for k, fs in blocos.items():
        with open(os.path.join(pasta, 't', f'{k}.json'), 'w', encoding='utf-8') as fh:
            json.dump({'f': fs}, fh, ensure_ascii=False, separators=(',', ':'))
    if mun:
        os.makedirs(os.path.join(pasta, 'mun'), exist_ok=True)
        for m, idx in mun.items():
            with open(os.path.join(pasta, 'mun', f'{m}.json'), 'w', encoding='utf-8') as fh:
                json.dump(idx, fh, ensure_ascii=False, separators=(',', ':'))
    return sorted(blocos)


def meta_anterior(uf):
    url = os.environ.get('BASE_ANTERIOR', f'{PONTE}/base/{uf}/meta.json').replace('{UF}', uf)
    try:
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode('utf-8'))
    except Exception as e:  # noqa: BLE001 — primeira vez: ainda não existe
        print(f'(sem meta anterior: {e})', flush=True)
        return {}


def main():
    ufs = [u.strip().upper() for u in os.environ.get('BASE_UFS', 'MA').split(',') if u.strip()]
    temas = [t.strip() for t in os.environ.get('BASE_TEMAS', 'car,sigef,emb').split(',') if t.strip()]
    falhas = 0
    for uf in ufs:
        ant = meta_anterior(uf)
        meta = {'uf': uf, 'tile': TILE, 'gerado': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%MZ'),
                'temas': dict(ant.get('temas') or {})}
        atualizados = []
        for tk in temas:
            try:
                feats, total, carga = baixar_tema(uf, tk)
                n_ant = ((ant.get('temas') or {}).get(tk) or {}).get('n') or 0
                if not feats or (n_ant and len(feats) < QUEDA_MAX * n_ant):
                    raise RuntimeError(f'vieram só {len(feats)} feições (semana anterior: {n_ant}); mantive a base anterior')
                blocos = gravar_tema(uf, tk, feats)
                meta['temas'][tk] = {'nome': TEMAS[tk]['nome'], 'n': len(feats), 'total_servico': total, 'blocos': blocos,
                                     'baixado': meta['gerado'], **({'carga': carga} if carga else {})}
                atualizados.append(tk)
                print(f'[{uf} {tk}] OK: {len(feats)} feições em {len(blocos)} blocos', flush=True)
            except Exception as e:  # noqa: BLE001 — um tema com problema não derruba os outros
                falhas += 1
                print(f'[{uf} {tk}] FALHOU: {e}', flush=True)
                if tk in meta['temas']:
                    meta['temas'][tk]['ultima_falha'] = f"{meta['gerado']}: {e}"
        os.makedirs(os.path.join(SAIDA, uf), exist_ok=True)
        with open(os.path.join(SAIDA, uf, 'meta.json'), 'w', encoding='utf-8') as fh:
            json.dump(meta, fh, ensure_ascii=False, indent=1)
        with open(os.path.join(SAIDA, uf, 'atualizados.txt'), 'w') as fh:
            fh.write('\n'.join(atualizados))
    sys.exit(1 if falhas and falhas == len(ufs) * len(temas) else 0)


if __name__ == '__main__':
    main()
