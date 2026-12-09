# Facilitu

**Finanças da família em um app de código aberto, instalado no seu próprio servidor.** Acompanhe gastos, faturas e orçamentos em conjunto. A sincronização bancária via Open Finance é opcional.

[English](README.md) · O app está em português do Brasil.

[Instalar com Docker Compose](#instalação-com-docker-compose) · [Android](#android-e-app-web) · [Pedir ajuda](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) · [Contribuir](CONTRIBUTING.md)

![Visão geral da família no Facilitu com receitas, despesas por categoria e evolução mensal em reais](docs/screenshots/overview.webp)

As imagens mostram uma família e valores fictícios.

<details>
<summary>Veja uma fatura de cartão e a previsão de fluxo de caixa</summary>

![Fatura aberta do cartão com total, compras por categoria, parcelas em andamento e faturas futuras](docs/screenshots/card-bills.webp)

![Previsão de fluxo de caixa para 90 dias com gráfico de saldo, próximas faturas e lançamentos recorrentes](docs/screenshots/planning.webp)

</details>

## Instalação com Docker Compose

Você precisa de um servidor Linux (amd64 ou arm64), Docker Engine com Compose v2 (com suporte a `--wait`), um domínio e um proxy reverso com HTTPS. O Compose inclui PostgreSQL e Redis. Use o Git ou baixe o código-fonte da [versão publicada](https://github.com/jonasbpa/facilitu/releases/latest).

1. Abra o diretório da versão escolhida e copie `.env.example` para `.env`. Restrinja o acesso ao arquivo com `chmod 600 .env`.
2. Defina `APP_ORIGIN` com o endereço HTTPS da sua instalação e `FACILITU_VERSION` com o número da versão sem o `v`, por exemplo `0.1.1`. Use `openssl rand -hex 32` para gerar um valor diferente para cada variável `POSTGRES_PASSWORD`, `AUTH_SECRET` e `BOOTSTRAP_TOKEN`.
3. Configure o [proxy HTTPS](SELF_HOSTING.md#serve-https). No mesmo diretório, baixe as imagens da versão e inicie os serviços com os comandos abaixo.

   ```sh
   docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml pull
   docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml up -d --wait api worker web
   ```
4. Abra o app, selecione **Criar conta** e cole o valor de `BOOTSTRAP_TOKEN` em **Código de configuração**. Depois de criar a família, remova o valor do arquivo e recrie a API. Por padrão, novos cadastros exigem convite.

Um serviço opcional de backup grava todos os dias cópias do banco de dados criptografadas com age no Cloudflare R2, em qualquer bucket compatível com S3 ou num diretório local. [Backups criptografados](SELF_HOSTING.md#backups)

[Guia de instalação e hospedagem](SELF_HOSTING.md) · [Compilar as imagens localmente](SELF_HOSTING.md#build-from-your-checkout) · [Fazer backup e atualizar](SELF_HOSTING.md#backup-restore-and-upgrade)

## O que dá para fazer

- Lançar despesas e receitas manualmente, importar extratos OFX ou CSV e exportar transações em CSV ou XLSX.
- Acompanhar faturas, parcelas e compromissos dos próximos meses. O Facilitu estima faturas futuras e complementa as faturas com dados do banco quando disponíveis.
- Montar orçamentos por categoria, acompanhar metas e patrimônio e prever o fluxo de caixa com lançamentos recorrentes e faturas. A tela de IRPF reúne despesas para conferência.
- Compartilhar contas com a família, convidar pessoas e manter contas privadas fora da visão e dos totais dos outros membros. Use **Ocultar valores** quando quiser esconder os valores na tela.
- Sincronizar contas bancárias e cartões pelo Meu Pluggy. Use sua própria conta e seu próprio aplicativo de desenvolvimento na Pluggy. O acesso gratuito é pessoal, limitado a até cinco conexões para consultar seus próprios dados e exclui uso comercial. A disponibilidade de dados depende do banco, e a atualização do Meu Pluggy ocorre a cada 24 horas. [Guia do Meu Pluggy](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use)
- Usar o assistente com a chave OpenAI, Anthropic ou DeepSeek da sua família. O assistente responde perguntas e sugere alterações que você pode confirmar. A categorização por IA é ativada separadamente.

## Android e app web

O app web pode ser instalado pelo navegador. Para instalar o app Android, gere um APK com Expo EAS para o endereço do seu servidor. Notificações no Android usam Firebase. Links verificados e chaves de acesso no Android precisam da configuração do certificado que assina o APK e do arquivo `assetlinks.json`. [Guia de compilação para Android](apps/mobile/README.md)

## Perguntas frequentes

**Preciso conectar meu banco ou configurar IA?** Você pode começar com contas manuais e importação de extratos, sem configurar esses serviços. Para experimentar, importe o [extrato fictício](docs/examples/sample-statement.csv) em uma conta de teste.

**Onde ficam os meus dados?** Os dados financeiros ficam no PostgreSQL da sua instalação. Ao ativar integrações, o app também se comunica com os provedores correspondentes. [Dados e privacidade](SELF_HOSTING.md#data-and-privacy)

**Onde posso pedir ajuda?** Use a área de [perguntas e respostas](https://github.com/jonasbpa/facilitu/discussions/categories/q-a). Para sugerir algo novo, use [Ideias](https://github.com/jonasbpa/facilitu/discussions/categories/ideas). Use dados fictícios ao descrever um problema.

[Relatar um bug](https://github.com/jonasbpa/facilitu/issues/new/choose) · [Reportar uma vulnerabilidade em privado](SECURITY.md) · [Código de Conduta](CODE_OF_CONDUCT.md) · [Versões](https://github.com/jonasbpa/facilitu/releases) · [Licença AGPL-3.0-or-later](LICENSE)
