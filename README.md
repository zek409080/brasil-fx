# Brasil FX

Estúdio de **efeitos visuais fictícios** sobre um mapa 3D do mundo inteiro, com o Brasil em destaque. Você escolhe um ponto no mapa, escolhe um efeito e roda uma "tomada" cinematográfica com contagem regressiva, clarão, onda de choque, partículas, fumaça, luzes dinâmicas e som sincronizado.

> Experiência fictícia: tamanhos, cores, tempos e sons são escolhas artísticas. O site não calcula alcance, energia ou danos de nada real.

## Como abrir

- **Direto no navegador:** dê dois cliques em `index.html`. Funciona sem servidor, mas precisa de internet (o three.js e as fontes vêm de CDN).
- **Com servidor local** (opcional):

  ```bash
  python -m http.server 5510
  ```

  e abra `http://localhost:5510`.
- **Publicar:** é um site estático. Basta enviar a pasta inteira (sem `.claude/`) para qualquer hospedagem estática (Hostinger, Vercel, Netlify, GitHub Pages).

## Controles

| Ação | Mouse / teclado | Toque |
| --- | --- | --- |
| Girar o mapa | arrastar | um dedo |
| Aproximar | rolar | pinça |
| Mover | botão direito | dois dedos |
| Marcar ponto | clique | toque |
| Iniciar | `Enter` | botão **Iniciar simulação** |
| Pausar / continuar | `Espaço` | botão ⏸ |
| Repetir a mesma tomada | `R` | botão ↺ |
| Limpar (o ponto e a tomada; as crateras ficam) | `Backspace` | botão 🗑 |
| Resetar mapa (apaga crateras, montanhas e fendas salvas; pede um segundo clique) | `T` | botão ao lado do 🗑 |
| Silenciar | `M` | botão de som |
| Trocar efeito | `1` a `9` | cartões do painel |
| Foto em 4K | `P` | Ajustes > Câmera |
| Gravar vídeo (de novo para parar) | `V` | Ajustes > Câmera |
| Mostrar FPS | `F` | Ajustes > Imagem |
| Trocar a hora (dia, tarde, noite) | `H` | botões ☀ |
| Mapa / globo | `G` | botão **Globo** |
| Brasil / mundo inteiro | clicar em **Mapa 3D** de novo | igual |
| Mexer na água | passar o mouse sobre o mar | |
| Guiar o raio (FX-27) | mexer o mouse, setas ou `W` `A` `S` `D` | arrastar o dedo |
| Força total do raio | segurar o clique ou `Shift` | segurar **Força total** |
| Desligar o raio | `Esc` | botão **Desligar** |
| Jogar mais planetas (FX-28 a FX-33) | clicar no mapa durante a tomada | tocar no mapa |

**Ajustes** tem três abas:

- **Imagem:** qualidade, resolução (até 4K), alvo de quadros (60, 120 ou 180), reconstrução, ray tracing (desligado, ligado, ultra), fumaça, luz das explosões, bloom, saturação, contraste, temperatura, efeitos de lente e medidor de FPS.
- **Cena:** hora do dia, relógio que anda sozinho, clima (céu limpo, nuvens, nublado, chuva, tempestade, neve, neblina), agitação do mar, física da água (desligada, ligada, alta), vento e direção, densidade da fumaça, quantidade de faíscas e cubos, nomes e divisas, crateras.
- **Câmera:** enquadramento (Cinema, Órbita, Helicóptero, Travelling, Rente ao chão, Aérea, De cima, Livre), câmera lenta, tremor, abertura da lente, foto em 4K, gravação de vídeo e "Reduzir efeitos visuais" (vem ligado para quem usa *reduzir movimento* no sistema).

## Efeitos

| Código | Nome | O que mostra |
| --- | --- | --- |
| FX-01 | Bola de fogo | Clarão, labaredas, faíscas, fumaça escura e anel no chão |
| FX-02 | Meteoro | Bólido cruzando o céu, detritos e parede de poeira |
| FX-03 | Pulso de plasma | Carga elétrica, esfera de energia, arcos e anéis neon |
| FX-04 | Supernova | Núcleo estelar, nebulosa colorida, anéis e feixes de pulsar |
| FX-05 | Fogos de artifício | Quinze rojões coloridos com final em salva |
| FX-06 | Coluna solar | Clarão longo, coluna de fogo que sobe e se abre em nuvem, anel de condensação |
| FX-07 | Onda fantasma | Pulso verde quase silencioso, esfera translúcida e anéis, sem fogo |
| FX-08 | Tapete de chamas | Linhas de fogo que correm pelo chão, brasas e fumaça baixa |
| FX-09 | Chuva de faíscas | Doze estouros pequenos em sequência ao redor do ponto |
| FX-10 | Nuvem de ignição | Névoa que se espalha pelo chão e acende toda de uma vez |
| FX-11 | Apagão | Pulso azul com raios; o mapa apaga e as luzes voltam piscando |
| FX-12 | Nuclear | Visual de filme: clarão branco, bola de fogo, cogumelo, anel de condensação e onda de choque. Sem escala real |
| FX-13 | Bomba Ridícula | Potência ×1000 de mentira: clarão gigante, coluna de luz até o céu, chuva de cubos em brasa e cratera enorme |
| FX-14 | Explosão de pixels | A bola de fogo inteira é feita de cubos brilhantes, com anel de pixels ciano |
| FX-15 | Buraco negro | Núcleo escuro com disco de luz que suga poeira e blocos do chão e colapsa num estouro violeta |
| FX-16 | Tornado (evento) | Nuvem de tempestade com raios e um funil de vento que anda pelo chão sugando os blocos |
| FX-17 | Tsunami (evento) | Uma parede de água simulada vem do mar, passa por cima da costa, alaga a terra, arrasta blocos e escorre de volta em cachoeiras |
| FX-18 | Vulcão (evento) | O chão sobe numa montanha que entra em erupção: lava, bombas em cubos, cinza e raios |
| FX-19 | Terremoto (evento) | Tremor forte, ondas sísmicas e fendas que se abrem em linhas |
| FX-20 | Ataque alienígena (evento) | Nave-mãe com raio trator que puxa blocos; naves menores atiram lasers |
| FX-21 | Raio orbital | Uma coluna de luz desce do espaço e corta o chão em linha, deixando uma vala em brasa |
| FX-22 | Chuva de meteoros | Catorze bólidos riscam o céu e abrem crateras pela região |
| FX-23 | Explosão submarina | Cúpula, coluna de água, ondas em anel e chuva de gotas (melhor no mar) |
| FX-24 | Tornado de fogo (evento) | Um redemoinho de chamas que ilumina tudo em volta e suga os blocos |
| FX-25 | Tempestade de raios (evento) | Nuvem carregada e uma sequência de raios que racham o chão |
| FX-26 | Nova de gelo | Explosão azul e branca de névoa gelada, cristais e cubos de gelo |
| FX-27 | Raio guiado | Um raio que vem do espaço e que **você controla**: segue o mouse ou o dedo e cava uma vala por onde passa |
| FX-28 | Arremessar a Lua | A Lua em blocos cai do céu e se despedaça |
| FX-29 | Arremessar Marte | Planeta vermelho, com muita poeira |
| FX-30 | Arremessar Júpiter | O maior de todos |
| FX-31 | Arremessar Saturno | Cai com o anel e tudo |
| FX-32 | Arremessar o Sol | Uma bola de fogo que ilumina a região inteira |
| FX-33 | Arremessar um cometa | Gelo, cauda azul e névoa fria |

As teclas `1` a `9` escolhem os nove primeiros efeitos; os outros ficam nos cartões.

## Raio guiado e planetas

**Raio guiado (FX-27):** depois da contagem o raio liga e segue o mouse (ou o dedo). Ele tem 22 segundos de energia; em **Força total** fica violeta, cava mais e gasta mais rápido. Enquanto o raio está ligado, o botão direito gira a câmera. No mapa plano, a câmera acompanha quando o raio chega perto da borda da tela. **Repetir** refaz o mesmo caminho.

**Planetas (FX-28 a FX-33):** cada um é feito de blocos, faz sombra enquanto cai e se quebra na batida. Durante a tomada, clique em outros lugares para jogar mais, até cinco por vez. Dá para trocar de planeta na lista entre um arremesso e outro.

Tamanhos e velocidades são inventados para a cena e não têm relação com os astros reais.

## Criar meu efeito

O botão **Criar meu efeito** abre um editor com nome, três cores (núcleo, chamas, fumaça), controles de tamanho, fogo, fumaça, faíscas, onda de choque, clarão, tremor e altura, e quatro tipos de som. **Testar no ponto** roda o rascunho no ponto marcado; **Salvar** cria um cartão `MEU-01`, `MEU-02`... (até 12). Os efeitos ficam guardados só neste navegador (localStorage). Selecione um efeito seu e use **Editar** para mudar ou apagar.

## Mapa em blocos e crateras

O mapa plano tem **o mundo inteiro**: cerca de 1 milhão de blocos no computador (430 mil no celular), com relevo leve, todos os países, os estados do Brasil e os nomes. Dá para explodir em qualquer lugar. O mapa abre no Brasil; clicar em **Mapa 3D** de novo afasta até o mundo todo. As divisas e o litoral aparecem nas bordas dos próprios blocos. De longe os blocos são agrupados em blocos maiores (quatro níveis de detalhe). Com **Cratera em blocos** ligada (Ajustes), cada explosão arranca os blocos do centro (os do meio saem em brasa e esfriam no ar) e afunda o terreno numa cratera em degraus.

**As crateras ficam salvas no navegador**: continuam lá ao recarregar a página. Explodir de novo no mesmo lugar **cava mais fundo**, inclusive abaixo do nível do mar, até um fundo máximo. Ao fim de cada tomada aparece quantos blocos de fundo a cratera tem. **Limpar** só tira o ponto; para apagar as crateras use o botão **Resetar mapa** (ao lado da lixeira, ou tecla `T`). A profundidade é **só visual**, proporcional à intensidade artística do efeito, e não representa nenhuma força real.

## Física da água

A água em volta do ponto que a câmera olha é **simulada na placa de vídeo** (`js/water.js`, equações de águas rasas), no mapa e no globo:

- as ondas batem na costa, voltam e fazem espuma onde quebram;
- uma explosão no mar abre um buraco na água, que se fecha e solta anéis de onda;
- cratera aberta na beira do mar **alaga** e continua alagada; a chuva também enche crateras;
- o tsunami passa por cima da costa, inunda a terra e escorre de volta pelas paredes dos blocos;
- o buraco negro puxa e gira a água; blocos que caem no mar fazem ondas e boiam ou afundam;
- no mapa plano, o mouse deixa um rastro ao passar sobre o mar.

É uma simulação para imagem, sem unidades reais. Fora da área simulada o mar usa só as ondas por FFT. Em **Ajustes > Cena > Física da água** dá para desligar ou aumentar a resolução.

## Ray tracing, 4K e imagem

O navegador **não dá acesso ao hardware de ray tracing** da placa (RTX / Ray Accelerators). Por isso os raios são traçados **por software, dentro dos shaders**, percorrendo a grade de blocos do mapa e do globo:

- **Luz traçada** (`js/rt.js`): sombra suave do sol, luz indireta com cor, luz e sombra das explosões e reflexos do terreno na água. Os raios são calculados em meia resolução, acumulados entre quadros e limpos por um filtro.
- **4K por reconstrução** (`js/gfx.js`): a cena é desenhada numa resolução interna menor e reconstruída em 3840×2160 juntando quadros seguidos (mesma ideia do FSR 2). A resolução interna sobe e desce sozinha para segurar o alvo de quadros. Em **Nativa**, desenha tudo em 4K de verdade, e pesa mais. A **foto** é sempre nativa.
- **Água** (`js/ocean.js`): ondas simuladas com FFT em duas escalas, espuma nas cristas e na costa, refração, água rasa, cáusticas e reflexo do sol, do fogo e da fumaça.
- **Fogo e fumaça** (`js/volume.js`): nuvem 3D calculada ponto a ponto, movida por uma simulação de fluido na placa de vídeo (`js/smoke.js`), com sombra própria, luz que se espalha por dentro, fuligem, poeira que rola e vento que carrega tudo.
- **Céu** (`js/env.js`): espalhamento da luz na atmosfera conforme a hora (0 a 24 h), nuvens, estrelas e lua.
- **Lente:** íris automática que fecha no clarão e reabre devagar, onda de choque que entorta a imagem, ar quente, raios de luz, bloom, lente gravitacional no buraco negro.

As formas, cores e tempos são artísticos. Medido numa Radeon RX 6800 XT com saída em 4K e ray tracing ligado: média de 89 a 115 fps com nuclear, raio guiado, Júpiter e tsunami, no mapa e no globo. Placas mais fracas usam 1080p ou 1440p em Auto; no celular o ray tracing vem desligado.

## Eventos

Os efeitos marcados como **evento** mexem no terreno de um jeito próprio, sempre só visual:

- **Tornado:** deixa um rastro por onde o funil passa, com os blocos sugados em espiral para cima.
- **Tsunami:** vem do mar para a terra (se houver mar por perto), e a frente da onda arrasta os blocos.
- **Vulcão:** levanta uma montanha de blocos com cratera no topo.
- **Terremoto:** abre fendas fundas em linhas, com degraus.
- **Ataque alienígena:** abre um buraco com o raio trator e crateras onde os lasers acertam.

Tudo isso funciona no mapa e no globo e fica salvo como as crateras.

## Potência e luz

No editor (**Criar meu efeito**), o controle **Potência** vai de Normal a **Ridícula** (×1 a ×1000, um número de brincadeira). Ele aumenta o tamanho, a luz, o tremor, a duração e a cratera, e a partir de certo ponto acrescenta cubos em brasa, anel de choque e uma coluna de luz até o céu. Nos Ajustes, **Luz das explosões** (50% a 250%) deixa as luzes dos efeitos, o clarão e o brilho mais fortes ou mais suaves.

## Chegar como míssil

A opção **Chegar como míssil** (abaixo da lista de efeitos) vale para qualquer efeito: durante a contagem, um projétil fictício sobe em arco, com rastro de fumaça e som de aproximação, e chega ao ponto no momento da detonação. Dá para marcar qualquer ponto do mapa ou do globo.

## Globo em blocos (qualquer lugar do planeta)

O botão **Globo** (ou a tecla `G`) mostra a Terra inteira feita de blocos, bem maior que o globo antigo: cerca de 113 mil colunas no computador e 32 mil no celular, com os países do mundo e os estados do Brasil. O mar também é quadriculado. Passe o mouse para ver o nome do país ou do oceano.

Clique ou toque em **qualquer lugar**, terra ou mar. O planeta gira até o ponto ficar à sua frente e a câmera desce até ele. Aí é só escolher o efeito (inclusive o nuclear e os seus) e iniciar, com ou sem **Chegar como míssil**. Na terra, os blocos voam e fica uma cratera que se acumula com as próximas e fica salva. No mar, a água reage e não há cratera. Clique em **Globo** de novo para afastar e ver o planeta inteiro. **Aleatório** sorteia um ponto em terra firme.

O mapa plano e o planeta têm crateras separadas. Tudo continua **só visual**, sem cálculo de força, alcance ou danos.

"Repetir" reproduz a mesma tomada quadro a quadro (mesma semente aleatória). "Nova simulação" gera uma variação.

## Publicação (Railway)

O site está no ar em https://site-production-1c98.up.railway.app, servido pelo Railway a partir deste repositório (https://github.com/zek409080/brasil-fx). O `Dockerfile` usa o servidor Caddy (`Caddyfile`) para entregar os arquivos estáticos com compressão. Cada `git push` na branch `main` publica uma nova versão automaticamente.

## Estrutura

```
index.html          interface e carregamento do three.js (importmap + CDN jsDelivr)
css/style.css       visual (tema escuro único, vidro, molas, gaveta no celular)
js/brasil-geo.js    malha das UFs (IBGE), simplificada e com rótulos
js/util.js          aleatoriedade com semente, curvas, molas, formatação
js/audio.js         motor de som procedural (Web Audio, sem arquivos de áudio)
js/textures.js      texturas procedurais (fumaça, brilho, faísca, ruído)
js/env.js           ruído 3D, biomas, clima, hora do dia e céu físico
js/smoke.js         simulação de fluido da fumaça na GPU
js/volume.js        fogo e fumaça volumétricos
js/rt.js            ray tracing por software: sombras, luz indireta e reflexos
js/ocean.js         ondas por FFT e sombreamento da água
js/water.js         física da água (águas rasas na GPU), espuma e respingos
js/world.js         países e estados numa grade só, para o mapa e o globo
js/gfx.js           ordem dos passes, reconstrução em 4K, resolução dinâmica, bloom, íris e lente
js/weather.js       chuva, neve, relâmpagos e som ambiente
js/studio.js        painel de ajustes em abas
js/particles.js     partículas na GPU com movimento analítico no shader
js/parts.js         clarões, domo de choque, anéis, raios, feixes, reflexos de lente
js/map.js           mapa do mundo em blocos, níveis de detalhe, mar, enchente e crateras
js/planet.js        planeta em blocos (esfera-cubo), crateras e destroços em qualquer ponto
js/mundo-geo.js     países do mundo (Natural Earth 1:110m)
js/effects.js       os efeitos FX-01 a FX-12 e o construtor do editor (com potência)
js/effects-extra.js Bomba Ridícula, Explosão de pixels e Buraco negro
js/effects-weather.js eventos: tornado, tsunami, vulcão, terremoto e ataque alienígena
js/effects-plus.js  raio orbital, meteoros, submarina, tornado de fogo, raios e gelo
js/effects-space.js raio guiado e planetas para arremessar
js/app.js           renderização, câmera, interface, tomadas e qualidade adaptativa
```

**Desempenho:** a resolução interna se ajusta sozinha pelo tempo medido na placa de vídeo. Se nem isso bastar, em Auto o site baixa a resolução de saída e, por último, desliga o ray tracing. Os shaders são compilados em paralelo na abertura para não travar no momento da explosão.

**Depuração:** no console, `BRASIL_FX` expõe o estado (`phase`, `take`, `quality`) e atalhos de teste (`manual()`, `seek(t)`, `step(n)`).

## Créditos

- Malha territorial: IBGE, API de malhas v3 (qualidade mínima).
- Países do mundo: Natural Earth 1:110m via world-atlas (domínio público).
- Motor 3D: [three.js](https://threejs.org) r180 (licença MIT).
- Fontes: Big Shoulders Display, Instrument Sans e JetBrains Mono (Google Fonts, licença OFL).
