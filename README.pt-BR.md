# Facilitu

**Finanças da família em um app de código aberto, instalado no seu próprio servidor.** Acompanhe gastos, faturas e orçamentos em conjunto. A sincronização bancária via Open Finance, pelo Pluggy, é opcional.

[English](README.md) · O app está em português do Brasil.

[Instalar no Ubuntu](#instalação-em-um-servidor-ubuntu) · [Instalar com Docker Compose](#instalação-com-docker-compose) · [Android](#android-e-app-web) · [Pedir ajuda](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) · [Contribuir](CONTRIBUTING.md)

![Visão geral da família no Facilitu com receitas, despesas por categoria e evolução mensal em reais](docs/screenshots/overview.webp)

As imagens mostram uma família e valores fictícios.

<details>
<summary>Veja uma fatura de cartão e a previsão de fluxo de caixa</summary>

![Fatura aberta do cartão com total, compras por categoria, parcelas em andamento e faturas futuras](docs/screenshots/card-bills.webp)

![Previsão de fluxo de caixa para 90 dias com gráfico de saldo, próximas faturas e lançamentos recorrentes](docs/screenshots/planning.webp)

</details>

## Instalação em um servidor Ubuntu

Use este caminho em um servidor só para o Facilitu. O instalador exige Ubuntu 24.04 (amd64 ou arm64) e um domínio que aponte para o servidor. Ele instala o Docker, configura o HTTPS com Caddy e o firewall e gera as chaves no próprio servidor. Se você nunca cuidou de um servidor, siga o [guia passo a passo](docs/friend-setup.md), que começa pela criação dele.

```sh
curl -fL https://github.com/jonasbpa/facilitu/archive/refs/tags/v0.3.0.tar.gz | tar xz
cd facilitu-0.3.0
sudo bash deploy/self-host/install.sh app.example.com 0.3.0 203.0.113.7/32 America/Sao_Paulo
```

Troque os quatro valores: seu endereço, a [versão](https://github.com/jonasbpa/facilitu/releases/latest) sem o `v`, o endereço IPv4 de onde você administra o servidor, seguido de `/32`, e seu fuso horário. Depois da instalação, o servidor só aceita SSH a partir desse endereço IPv4.

Mostre o código de configuração com `sudo cat /var/lib/facilitu/bootstrap-token`. Abra seu endereço HTTPS, escolha **Criar conta** e cole o código em **Código de configuração**. Depois, execute `sudo facilitu-host finish-setup` para apagar o código. [Detalhes do instalador](SELF_HOSTING.md#ubuntu-installer-and-instance-settings)

A v0.3.0 é a primeira versão com o instalador e o atualizador. Eles foram testados em um sistema Ubuntu 24.04 amd64 descartável. Ainda não foram testados em um servidor ARM64 real da Oracle Cloud nem em uma atualização entre duas versões publicadas.

## Instalação com Docker Compose

Use este caminho para rodar o Facilitu ao lado de outros serviços ou atrás do seu próprio proxy. Você precisa de um servidor Linux (amd64 ou arm64), Docker Engine com Compose v2 (com suporte a `--wait`) e um domínio com proxy reverso HTTPS. Use o Git para clonar a versão ou baixe o código-fonte dela. O Compose inclui PostgreSQL e Redis. Você pode começar com contas manuais e importação de extratos OFX ou CSV.

Escolha uma [versão publicada](https://github.com/jonasbpa/facilitu/releases/latest) e comece pela tag correspondente. Este exemplo usa a v0.3.0.

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/jonasbpa/facilitu.git
cd facilitu
cp .env.example .env
chmod 600 .env
```

No `.env`, defina `APP_ORIGIN` com seu endereço HTTPS e `FACILITU_VERSION=0.3.0`. Gere um valor diferente para cada variável `POSTGRES_PASSWORD`, `AUTH_SECRET`, `BOOTSTRAP_TOKEN` e `INSTANCE_CONFIG_KEY` com `openssl rand -hex 32`. Siga a [configuração de HTTPS](SELF_HOSTING.md#serve-https) para as portas da API e do app web.

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml pull
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml up -d --wait api worker web
```

O Compose baixa as quatro [imagens do GHCR](SELF_HOSTING.md#run-a-released-version) e aplica as migrações do banco de dados. Abra seu endereço HTTPS, escolha **Criar conta** e cole o valor de `BOOTSTRAP_TOKEN` em **Código de configuração**. Depois, remova o valor do arquivo e recrie a API. Após a primeira família, novos cadastros exigem convite por padrão.

[Guia de instalação e hospedagem](SELF_HOSTING.md) · [Compilar as imagens localmente](SELF_HOSTING.md#build-from-your-checkout) · [Fazer backup e atualizar](SELF_HOSTING.md#backup-restore-and-upgrade)

## Como cuidar da instância

- **Proprietário da instância.** A conta criada com o código de configuração é a proprietária da instância, seja qual for o papel dela em uma família. Só essa pessoa vê **Configurações → Instância**, onde ficam as credenciais do Pluggy e do Resend, a versão, a última sincronização, o último backup verificado, o espaço livre e o histórico de operações. Uma instância criada antes da v0.3.0 [define o proprietário uma única vez](SELF_HOSTING.md#ubuntu-installer-and-instance-settings), no servidor.
- **Backups criptografados.** Um serviço opcional grava todos os dias cópias do banco de dados criptografadas com [age](https://age-encryption.org) no Cloudflare R2, em outro bucket compatível com S3 ou em um diretório local. Ele fica desligado até você configurar. O servidor não consegue abrir as próprias cópias. Se você perder a chave, ninguém mais consegue. [Configurar os backups](SELF_HOSTING.md#backups)
- **Atualizações automáticas.** Servidores criados com o instalador do Ubuntu instalam as novas versões às 3h, três dias depois da publicação. Você pode mudar o horário, desligar ou usar **Atualizar agora**. Cada atualização confere a origem da versão, faz um backup e aplica as migrações em uma cópia dos dados. O site fecha enquanto isso. Se uma etapa falhar, a versão anterior volta com os dados dela. Se ela também não abrir, o site fica fechado até você [recuperá-lo no servidor](SELF_HOSTING.md#if-recovery-fails). Sem backup configurado, nada é atualizado. Instalações com Docker Compose são [atualizadas manualmente](SELF_HOSTING.md#upgrade). [Como funcionam as atualizações](SELF_HOSTING.md#updates)
- **Acesso de suporte.** Em servidores criados com o instalador, você pode dar a quem ajuda uma conta SSH de uma hora, sem permissão de administrador. Ela serve para olhar o sistema, não para consertá-lo. Quem recebe acesso completo de administrador pode ler todos os seus dados. [Acesso de suporte](docs/friend-setup.md#quando-pedir-ajuda)

## O que dá para fazer

- **Contas e lançamentos:** lance manualmente, importe extratos OFX ou CSV, exporte lançamentos filtrados em CSV ou XLSX, divida valores, anote e edite vários de uma vez. A categorização usa as regras da família, a memória de estabelecimentos e as categorias do Pluggy. O Facilitu reconhece transferências para ajudar a não contar o pagamento do cartão como um segundo gasto.
- **Cartões de crédito:** acompanhe faturas abertas e fechadas, parcelas, faturas futuras estimadas e o melhor dia de compra, quando o cartão tem as datas do ciclo. O Facilitu calcula as faturas pelos lançamentos e usa os dados do banco quando disponíveis. Uma fatura vencida sem sinal claro de pagamento aparece como **Pagamento não confirmado**.
- **Planejamento da família:** use orçamentos, metas, sugestão de reserva de emergência, lançamentos recorrentes, previsão de fluxo de caixa e histórico do patrimônio. Painéis e relatórios mensais resumem os gastos. Os avisos apontam possíveis cobranças duplicadas, aumentos de preço, tarifas, orçamentos perto do limite, faturas a vencer e autorizações bancárias que vão expirar. A tela de Imposto de Renda reúne despesas para conferência.
- **Open Finance opcional:** use seu próprio aplicativo de desenvolvimento no Pluggy e sua conta no Meu Pluggy. A primeira sincronização pede até 365 dias, conforme os dados que o provedor tiver. Depois, o Facilitu busca só as novidades, todos os dias e, se você configurar, também por webhook.
- **Finanças compartilhadas e privadas:** defina papéis, convide pessoas e indique quem fez cada gasto. Contas privadas ficam fora da visão e dos totais dos outros membros. Use **Ocultar valores** quando quiser esconder os valores na tela.
- **Assistente de IA opcional:** use a chave OpenAI, Anthropic ou DeepSeek da sua família. O assistente responde perguntas e sugere alterações que você pode confirmar. A categorização por IA é ativada separadamente.

## Android e app web

Instale o app web pelo navegador. Ele pode enviar avisos em navegadores no computador, no Android e no iPhone. No iPhone, os avisos exigem iOS 16.4 ou mais novo e só funcionam depois de adicionar o app à Tela de Início e abri-lo por lá. Ligue os avisos em **Configurações → Notificações** em cada aparelho e envie um teste. O teste confirma que o serviço de avisos aceitou a mensagem, não que o aparelho a mostrou. A entrega em celulares reais ainda não foi verificada na v0.3.0. O instalador do Ubuntu cria o par de chaves VAPID necessário. Com Docker Compose, [gere o par você mesmo](SELF_HOSTING.md#web-push).

Entre com e-mail e senha ou com uma chave de acesso. Um aplicativo autenticador pode servir como segunda etapa. Configure Google ou GitHub no servidor para oferecer essas opções de login.

Também há um app nativo para Android, que você mesmo compila. No iPhone, use o app web. Gere o APK com Expo EAS para o seu servidor: configure seu projeto Expo, o endereço do servidor, o nome do pacote e o ID do projeto e execute `pnpm dlx eas-cli build --platform android --profile preview` em `apps/mobile`. As notificações no Android usam Firebase. Links verificados e chaves de acesso no Android precisam do certificado que assina o APK e do `assetlinks.json` correspondente no servidor. Para esses recursos, compile a imagem web a partir do código. [Guia de compilação para Android](apps/mobile/README.md)

## Perguntas frequentes

**Preciso conectar meu banco ou configurar IA?** Não. Crie contas manuais, lance despesas e receitas ou importe extratos OFX ou CSV. Para experimentar, importe o [extrato fictício](docs/examples/sample-statement.csv) em uma conta de teste. O Pluggy e os provedores de IA têm termos e preços próprios.

**Quais bancos funcionam e com que frequência os dados são atualizados?** A cobertura depende do Meu Pluggy. O acesso gratuito é pessoal, consulta seus próprios dados, permite até cinco conexões e exclui uso comercial. O Meu Pluggy atualiza os dados a cada 24 horas. Quando a autorização expira, você a renova pelo Pluggy. [Guia de uso pessoal do Pluggy](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) · [Configuração e renovação](SELF_HOSTING.md#connect-banks-with-pluggy)

**Onde ficam os meus dados?** Os dados financeiros ficam no PostgreSQL do seu servidor. Quem administra o servidor consegue lê-los. Ao ativar integrações, o app também se comunica com os provedores correspondentes. [Dados e privacidade](SELF_HOSTING.md#data-and-privacy) · [Backup e restauração](SELF_HOSTING.md#backup-restore-and-upgrade)

**Onde posso pedir ajuda?** Use a área de [perguntas e respostas](https://github.com/jonasbpa/facilitu/discussions/categories/q-a). Descreva sua instalação e use dados fictícios nos exemplos.

## Comunidade e contribuição

- [Faça uma pergunta](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) ou [sugira uma ideia](https://github.com/jonasbpa/facilitu/discussions/categories/ideas).
- [Relate um bug](https://github.com/jonasbpa/facilitu/issues/new/choose), veja o [trabalho em aberto](https://github.com/jonasbpa/facilitu/issues) ou comece pelo [guia de contribuição](CONTRIBUTING.md) e pelo [Código de Conduta](CODE_OF_CONDUCT.md).
- [Arquitetura e organização do repositório](docs/architecture.md) · [Conectores bancários](docs/connectors.md) · [Decisões de arquitetura](docs/adr/) · [Sistema de design](docs/design-system.md)
- [Versões](https://github.com/jonasbpa/facilitu/releases) · [Histórico de mudanças](CHANGELOG.md)

Relate vulnerabilidades pelo [canal privado](SECURITY.md). O Facilitu usa a licença [AGPL-3.0-or-later](LICENSE).
