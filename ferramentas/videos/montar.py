"""Monta o vídeo tutorial vertical (1080x1920, 30 fps) a partir dos quadros gravados por tutorial.mjs.
Narração em português com edge-tts (voz neural); se a voz falhar, o vídeo sai só com legendas.
Uso: python3 montar.py videos-saida/<roteiro> logo.webp
"""
import json, os, subprocess, sys, textwrap, shutil
from PIL import Image, ImageDraw, ImageFont, ImageFilter

PASTA, LOGO = sys.argv[1], sys.argv[2]
W, H, FPS = 1080, 1920, 30
VOZ = os.environ.get('VOZ', 'pt-BR-AntonioNeural')
FUNDO, VERDE, AMARELO = (11, 20, 15), (62, 207, 110), (255, 213, 74)
M = json.load(open(f'{PASTA}/manifesto.json', encoding='utf-8'))
TMP = f'{PASTA}/tmp'; shutil.rmtree(TMP, ignore_errors=True); os.makedirs(TMP)


def fonte(tam, negrito=True):
    for f in (['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'] if negrito else ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']):
        if os.path.exists(f):
            return ImageFont.truetype(f, tam)
    return ImageFont.load_default()


def run(cmd):
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def dur(arq):
    return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', arq]).decode().strip())


def falar(texto, saida, ritmo='+6%'):
    try:
        run(['edge-tts', '--voice', VOZ, f'--rate={ritmo}', '--text', texto, '--write-media', saida])
        return dur(saida)
    except Exception as e:  # noqa: BLE001
        print('voz falhou:', e)
        return None


logo = Image.open(LOGO).convert('RGBA')


def cabecalho(img, titulo):
    d = ImageDraw.Draw(img)
    lg = logo.copy(); lg.thumbnail((300, 96))
    img.paste(lg, (40, 30), lg)
    d.text((W - 40, 78), titulo, font=fonte(34), fill=(220, 235, 225), anchor='rm')


def legenda(img, texto):
    d = ImageDraw.Draw(img)
    f = fonte(46)
    linhas = textwrap.wrap(texto, 34)[:3]
    alt = 70 * len(linhas) + 50
    y0 = H - alt - 40
    d.rounded_rectangle((40, y0, W - 40, H - 40), 28, fill=(18, 40, 27), outline=VERDE, width=3)
    for i, l in enumerate(linhas):
        d.text((W // 2, y0 + 25 + 35 + i * 70), l, font=f, fill=(255, 255, 255), anchor='mm')


def compor(quadro, texto, saida):
    img = Image.new('RGB', (W, H), FUNDO)
    cabecalho(img, M.get('titulo', ''))
    tela = Image.open(quadro).convert('RGB')
    alt_max = H - 150 - 330
    esc = min(alt_max / tela.height, 900 / tela.width)
    tela = tela.resize((round(tela.width * esc), round(tela.height * esc)), Image.LANCZOS)
    x, y = (W - tela.width) // 2, 150
    sombra = Image.new('RGBA', (tela.width + 40, tela.height + 40), (0, 0, 0, 0))
    ImageDraw.Draw(sombra).rounded_rectangle((20, 20, tela.width + 20, tela.height + 20), 40, fill=(0, 0, 0, 160))
    img.paste(sombra.filter(ImageFilter.GaussianBlur(14)), (x - 20, y - 10), sombra.filter(ImageFilter.GaussianBlur(14)))
    masc = Image.new('L', tela.size, 0); ImageDraw.Draw(masc).rounded_rectangle((0, 0, tela.width, tela.height), 36, fill=255)
    img.paste(tela, (x, y), masc)
    legenda(img, texto)
    img.save(saida, quality=92)


def cartao(saida, grande, pequeno, rodape):
    img = Image.new('RGB', (W, H), FUNDO)
    d = ImageDraw.Draw(img)
    lg = logo.copy(); lg.thumbnail((760, 300))
    img.paste(lg, ((W - lg.width) // 2, 520), lg)
    d.text((W // 2, 960), grande, font=fonte(68), fill=(255, 255, 255), anchor='mm')
    for i, l in enumerate(textwrap.wrap(pequeno, 32)):
        d.text((W // 2, 1060 + i * 62), l, font=fonte(44, False), fill=(200, 225, 210), anchor='mm')
    d.text((W // 2, 1700), rodape, font=fonte(40), fill=VERDE, anchor='mm')
    img.save(saida, quality=92)


def cena(nome, imagens, audio, total):
    """imagens: [(arquivo, duração)]; a última se estende até 'total'."""
    lista = f'{TMP}/{nome}.txt'
    soma = sum(d for _, d in imagens[:-1])
    with open(lista, 'w') as fh:
        for i, (arq, d) in enumerate(imagens):
            d = max(d, total - soma) if i == len(imagens) - 1 else d
            fh.write(f"file '{os.path.abspath(arq)}'\nduration {max(1 / FPS, d):.3f}\n")
        fh.write(f"file '{os.path.abspath(imagens[-1][0])}'\n")
    tmp, final = f'{TMP}/{nome}.parcial.mp4', f'{TMP}/{nome}.mp4'
    aud = ['-i', audio] if audio else ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono']
    run(['ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', lista, *aud,
         '-vf', f'fps={FPS},format=yuv420p', '-af', 'apad', '-t', f'{total:.3f}',
         '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
         '-c:a', 'aac', '-ar', '48000', '-ac', '1', '-b:a', '128k', tmp])
    os.replace(tmp, final)
    return final



def compor_viral(quadro, texto, saida):
    img = Image.new('RGB', (W, H), FUNDO)
    d = ImageDraw.Draw(img)
    f = fonte(62)
    linhas = textwrap.wrap(texto, 24)[:3]
    for i, l in enumerate(linhas):
        y = 165 + round((i - (len(linhas) - 1) / 2) * 84)
        bb = d.textbbox((W // 2, y), l, font=f, anchor='mm')
        d.rounded_rectangle((bb[0] - 22, bb[1] - 14, bb[2] + 22, bb[3] + 14), 16, fill=AMARELO)
        d.text((W // 2, y), l, font=f, fill=(15, 20, 15), anchor='mm')
    tela = Image.open(quadro).convert('RGB')
    top, base = 300, H - 120
    esc = min((base - top) / tela.height, 1000 / tela.width)
    tela = tela.resize((round(tela.width * esc), round(tela.height * esc)), Image.LANCZOS)
    x, y = (W - tela.width) // 2, top + ((base - top) - tela.height) // 2
    masc = Image.new('L', tela.size, 0); ImageDraw.Draw(masc).rounded_rectangle((0, 0, tela.width, tela.height), 32, fill=255)
    img.paste(tela, (x, y), masc)
    lg = logo.copy(); lg.thumbnail((240, 80))
    img.paste(lg, ((W - lg.width) // 2, H - 100), lg)
    img.save(saida, quality=92)


def cartao_texto(saida, texto, rodape=None):
    img = Image.new('RGB', (W, H), FUNDO)
    d = ImageDraw.Draw(img)
    f = fonte(80)
    linhas = textwrap.wrap(texto, 18)
    y0 = H // 2 - len(linhas) * 55
    for i, l in enumerate(linhas):
        d.text((W // 2, y0 + i * 110), l, font=f, fill=(255, 255, 255) if i % 2 == 0 else AMARELO, anchor='mm')
    if rodape:
        lg = logo.copy(); lg.thumbnail((520, 200))
        img.paste(lg, ((W - lg.width) // 2, 1380), lg)
        d.text((W // 2, 1660), rodape, font=fonte(54), fill=VERDE, anchor='mm')
    img.save(saida, quality=92)


if M.get('estilo') == 'viral':
    cenas = []
    for i, ps in enumerate(M['passos']):
        if not ps['quadros']:
            continue
        imgs = []
        for q in ps['quadros']:
            saida = f"{TMP}/v_{os.path.basename(q['f'])}"
            compor_viral(f"{PASTA}/{q['f']}", ps['legenda'], saida)
            imgs.append((saida, q['dur']))
        a = f'{TMP}/vp{i:02d}.mp3'; da = falar(ps['fala'], a, '+12%') if ps.get('fala') else None
        cenas.append(cena(f'{i + 1:02d}', imgs, a if da else None, max(sum(d for _, d in imgs), (da or 0) + 0.25)))
    cartao_texto(f'{TMP}/gancho.jpg', M['gancho'])
    cartao_texto(f'{TMP}/cta.jpg', M['cta'], '@andre.zootec')
    a = f'{TMP}/vg.mp3'; da = falar(M['gancho'] + '.', a, '+12%')
    ganch = cena('00_gancho', [(f'{TMP}/gancho.jpg', 2.5)], a if da else None, max(2.5, (da or 0) + 0.3))
    a = f'{TMP}/vc.mp3'; da = falar(M['cta'] + '. Arroba André ponto Zootec.', a, '+8%')
    fim = cena('99_cta', [(f'{TMP}/cta.jpg', 3.5)], a if da else None, max(3.5, (da or 0) + 0.6))
    for nome, lista_c in (('telas', cenas), ('completo', [ganch, *cenas, fim])):
        lista = f'{TMP}/{nome}.txt'
        with open(lista, 'w') as fh:
            fh.writelines(f"file '{os.path.abspath(c)}'\n" for c in lista_c)
        final = f"{PASTA}/agrosat-viral-{nome}.mp4"
        run(['ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', lista, '-c', 'copy', '-movflags', '+faststart', final + '.parcial.mp4'])
        os.replace(final + '.parcial.mp4', final)
        print('vídeo:', final, f'{dur(final):.1f} s')
    sys.exit(0)

cenas = []
# abertura
t = f"AgroSat. {M.get('titulo', '')}."
a = f'{TMP}/abre.mp3'; da = falar(t, a)
cartao(f'{TMP}/abre.jpg', M.get('titulo', ''), M.get('subtitulo', ''), 'Tutorial AgroSat')
cenas.append(cena('00_abre', [(f'{TMP}/abre.jpg', 3)], a if da else None, max(3.2, (da or 0) + 0.8)))
# passos
for i, ps in enumerate(M['passos']):
    if not ps['quadros']:
        continue
    a = f'{TMP}/p{i:02d}.mp3'; da = falar(ps['fala'], a)
    imgs = []
    for q in ps['quadros']:
        saida = f"{TMP}/c_{os.path.basename(q['f'])}"
        compor(f"{PASTA}/{q['f']}", ps['legenda'], saida)
        imgs.append((saida, q['dur']))
    base = sum(d for _, d in imgs)
    total = max(base, (da or len(ps['fala']) * 0.065) + 0.6)
    cenas.append(cena(f'{i + 1:02d}', imgs, a if da else None, total))
    print(f'passo {i + 1}: {len(imgs)} quadros, {total:.1f} s', flush=True)
# fechamento
t = 'AgroSat, da André Zootec. Siga @andre.zootec para mais dicas.'
a = f'{TMP}/fim.mp3'; da = falar(t, a)
cartao(f'{TMP}/fim.jpg', 'AgroSat', 'Monitoramento de fazendas por satélite', 'André Zootec · @andre.zootec')
cenas.append(cena('99_fim', [(f'{TMP}/fim.jpg', 3)], a if da else None, max(3.5, (da or 0) + 1)))

lista = f'{TMP}/todas.txt'
with open(lista, 'w') as fh:
    fh.writelines(f"file '{os.path.abspath(c)}'\n" for c in cenas)
final = f"{PASTA}/agrosat-tutorial-{M['roteiro']}.mp4"
run(['ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', lista, '-c', 'copy', '-movflags', '+faststart', final + '.parcial.mp4'])
os.replace(final + '.parcial.mp4', final)
print('vídeo:', final, f'{dur(final):.1f} s')
