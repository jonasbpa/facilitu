# Facilitu no seu próprio servidor

Este guia é para quem nunca cuidou de um servidor. Siga as partes na ordem. No fim, o Facilitu funciona no seu endereço, seus dados ficam com você e existe uma cópia de segurança fora do servidor.

**O que é seu:** o servidor, o endereço, as chaves e os backups. Ninguém mais precisa ter acesso para o Facilitu funcionar.

**O que você confia a outros:** o programa vem das versões publicadas em [github.com/jonasbpa/facilitu](https://github.com/jonasbpa/facilitu). O servidor confere a origem de cada versão antes de instalar, mas quem publica as versões decide o que há nelas.

Quando aparecer algo em MAIÚSCULAS num comando, troque pelo seu valor. Copie um comando por vez e leia a resposta antes do próximo.

## O que preparar

- Um computador só seu, com Windows, Mac ou Linux.
- Um gerenciador de senhas. Crie nele uma pasta chamada **Facilitu**. Tudo que este guia manda guardar vai para lá.
- Um cartão de crédito para abrir a conta do servidor.
- Dois pen drives, ou outros dois lugares separados que não dependam da internet, para a chave do backup.
- Seu próprio endereço de internet (domínio), comprado em um registrador como o [Registro.br](https://registro.br).

**Se alguém emprestar um endereço**, como `x.jonasbpa.dev`: quem controla esse domínio pode tirar o Facilitu do ar, mandar seus visitantes para outro servidor e até obter um certificado válido para esse nome. Essa pessoa não ganha acesso ao seu servidor nem aos dados que já estão nele, mas uma página falsa poderia capturar sua senha. Com um domínio seu, isso não acontece. Trocar de endereço depois exige cadastrar as chaves de acesso e os avisos outra vez.

## 1. Crie o servidor

O caminho recomendado é a Oracle Cloud (OCI). Outro provedor com **Ubuntu 24.04**, 2 CPUs, 4 GB de memória e 40 GB de disco também serve. Nesse caso, crie o servidor lá e siga para a parte 2.

1. Abra uma conta em [oracle.com/cloud](https://www.oracle.com/cloud/) e escolha **Brazil East (São Paulo)** ou **Brazil Southeast (Vinhedo)** como região principal. Ela não pode ser trocada depois. Ative a verificação em duas etapas.
2. Mude a conta para **Pay As You Go**. Há uma cota gratuita por mês, mas **o que passar dela é cobrado**.
3. Em **Billing & Cost Management → Budgets**, crie um orçamento mensal baixo com alerta de **gasto real** para o seu e-mail. O alerta só avisa. Ele não impede a cobrança.
4. Em **Compute → Instances**, crie uma instância com:
   - imagem **Canonical Ubuntu 24.04**, versão para Arm (aarch64);
   - formato **VM.Standard.A1.Flex**, com 2 OCPUs e 12 GB de memória;
   - disco de inicialização de 50 GB;
   - uma rede com sub-rede pública e um endereço IPv4 público.
5. Na criação, a Oracle oferece um par de chaves SSH. Baixe a **chave privada** e guarde uma cópia no gerenciador de senhas. Ela é a chave da porta do servidor.
6. Anote o **endereço IP público** da instância.

Confira a [cota gratuita atual](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) antes de criar. Ela vale para a conta toda. Se a Oracle disser que não há capacidade, tente mais tarde ou use outro provedor.

## 2. Libere só o necessário na rede

1. Descubra o endereço IPv4 da sua internet em um site como [ifconfig.me](https://ifconfig.me). Escreva `/32` depois dele, por exemplo `203.0.113.7/32`. Este é o seu **endereço de administração**: só dele será possível entrar no servidor.
2. Na OCI, abra a rede da instância e a **Security List** da sub-rede. Deixe apenas estas entradas:

   | Origem                       | Protocolo | Porta | Para quê                   |
   | ---------------------------- | --------- | ----- | -------------------------- |
   | `0.0.0.0/0`                  | TCP       | 80    | emitir o certificado       |
   | `0.0.0.0/0`                  | TCP       | 443   | abrir o Facilitu           |
   | seu endereço de administração | TCP       | 22    | você administrar o servidor |

3. Apague a regra que libera a porta 22 para `0.0.0.0/0`, se existir. Pode manter as regras de ICMP. Em outro provedor, faça o mesmo no firewall do painel dele.

O endereço da internet de casa costuma mudar. Se um dia o servidor parar de aceitar você, veja [Meu endereço de internet mudou](#meu-endereço-de-internet-mudou).

## 3. Aponte o endereço

No painel do seu domínio, crie um registro do tipo **A** com o nome escolhido, por exemplo `financas.seudominio.com.br`, apontando para o IP público do servidor. Não crie registro **AAAA**. Se o seu serviço de DNS tiver a opção de proxy (a nuvem laranja da Cloudflare), deixe **desligada**.

## 4. Instale

1. No seu computador, abra o **PowerShell** (Windows) ou o **Terminal** (Mac e Linux) e entre no servidor. O usuário é `ubuntu` na Oracle.

   ```sh
   ssh -i CAMINHO_DA_CHAVE_PRIVADA ubuntu@IP_DO_SERVIDOR
   ```

   Na primeira vez, ele pergunta se você confia no servidor. Digite `yes`. No Mac e no Linux, se ele reclamar das permissões da chave, execute `chmod 600 CAMINHO_DA_CHAVE_PRIVADA` antes.

2. Crie uma senha para o usuário `ubuntu` e guarde-a no gerenciador. Ela serve para entrar pelo console do provedor se o SSH falhar. Pela internet, continua valendo só a chave.

   ```sh
   sudo passwd ubuntu
   ```

3. Veja o número da versão mais nova em [Releases](https://github.com/jonasbpa/facilitu/releases/latest), sem o `v`. Baixe e instale, trocando os quatro valores:

   ```sh
   curl -fL https://github.com/jonasbpa/facilitu/archive/refs/tags/vVERSAO.tar.gz | tar xz
   cd facilitu-VERSAO
   sudo bash deploy/self-host/install.sh financas.seudominio.com.br VERSAO 203.0.113.7/32 America/Sao_Paulo
   ```

   Se errar um valor antes de a instalação terminar, execute de novo com o valor certo. As chaves já criadas são mantidas.

4. **Sem fechar esta janela**, abra outra e entre de novo com o mesmo comando do passo 1. Se a segunda entrar, está tudo certo e você pode fechar as duas quando terminar. Se não entrar, use a primeira para corrigir.

## 5. Crie sua conta

1. No servidor, mostre o código de configuração. Não envie esse código a ninguém: quem o usar primeiro vira dono da instância.

   ```sh
   sudo cat /var/lib/facilitu/bootstrap-token
   ```

2. Abra `https://financas.seudominio.com.br`, escolha **Criar conta** e cole o código em **Código de configuração**.
3. Depois de entrar, apague o código do servidor:

   ```sh
   sudo facilitu-host finish-setup
   ```

Outras pessoas da casa entram por convite, em **Configurações**. Elas não veem a tela **Instância**, que é só sua.

## 6. Ligue o backup

Faça esta parte **antes** de conectar bancos. Sem ela, perder o servidor é perder os dados, e as atualizações não são instaladas.

O servidor fecha cada backup com um cadeado e envia para um armazenamento seu. Só a **chave do backup** abre esse cadeado, e ela nunca fica no servidor.

### Crie a chave, no seu computador

1. Instale o programa `age`, versão 1.3 ou mais nova. No Windows, execute `winget install FiloSottile.age` e abra o PowerShell de novo. No Mac, execute `brew install age zstd`.
2. Crie a chave e mostre a parte pública, que começa com `age1pq1`:

   ```sh
   age-keygen -pq -o facilitu-backup.key
   age-keygen -y facilitu-backup.key
   ```

3. Copie o arquivo `facilitu-backup.key` para os **dois lugares separados**. Abra cada cópia para conferir e depois apague o arquivo do computador. **Sem essa chave, ninguém abre os backups, nem você.** Quem tiver a chave e os backups lê todos os seus dados.

### Crie o armazenamento, na Cloudflare

1. Crie uma conta em [cloudflare.com](https://www.cloudflare.com), ative o **R2** e crie um bucket privado, por exemplo `facilitu-backup`.
2. Nas configurações do bucket, em **Object lifecycle rules**, crie três regras para apagar cópias antigas:

   | Prefixo             | Apagar depois de |
   | ------------------- | ---------------- |
   | `facilitu/daily/`   | 7 dias           |
   | `facilitu/weekly/`  | 28 dias          |
   | `facilitu/monthly/` | 184 dias         |

3. Em **Manage R2 API Tokens**, crie um token **Object Read & Write** só para esse bucket. Guarde o **Access Key ID**, a **Secret Access Key** e o endereço que termina em `.r2.cloudflarestorage.com`.
4. Crie uma conta em [healthchecks.io](https://healthchecks.io) e um check com período de 1 dia e tolerância de 2 horas. Copie o endereço de ping. Se um backup falhar ou não acontecer, você recebe um e-mail.

### Configure e faça o primeiro backup, no servidor

1. Abra o arquivo de configuração:

   ```sh
   sudo nano /var/lib/facilitu/backup.env
   ```

2. Cole estas linhas com os seus valores. Salve com `Ctrl+O` e `Enter`, e saia com `Ctrl+X`.

   ```ini
   RCLONE_CONFIG_R2_TYPE=s3
   RCLONE_CONFIG_R2_PROVIDER=Cloudflare
   RCLONE_CONFIG_R2_ENDPOINT=https://SUA_CONTA.r2.cloudflarestorage.com
   RCLONE_CONFIG_R2_ACCESS_KEY_ID=ACCESS_KEY_ID
   RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=SECRET_ACCESS_KEY
   BACKUP_TARGET=r2:facilitu-backup
   BACKUP_PREFIX=facilitu
   AGE_RECIPIENTS=age1pq1...
   HC_PING_URL=https://hc-ping.com/SEU_CODIGO
   ```

3. Faça o primeiro backup. O comando espera o envio, lê a cópia de volta para conferir e deixa o backup diário ligado.

   ```sh
   sudo facilitu-host backup
   ```

4. Em **Configurações → Instância**, confira a data em **Último backup verificado**.

### Guarde as chaves do servidor

O backup contém os dados, mas não as chaves do servidor. Mostre os dois arquivos e guarde o conteúdo inteiro de cada um no gerenciador de senhas. Não mande isso por mensagem.

```sh
sudo cat /var/lib/facilitu/instance.env
sudo cat /var/lib/facilitu/backup.env
```

### Teste a volta

Backup só vale depois de testado. Faça o passo a passo de [Abrir um backup](#abrir-um-backup) até aparecer o arquivo `facilitu.dump`. Isso prova que a chave guardada abre a cópia. Depois apague os arquivos abertos. Repita de tempos em tempos.

## 7. Conecte seus bancos

1. No [Meu Pluggy](https://meu.pluggy.ai), conecte os bancos com a sua conta e ative o **Acesso à API**. Ele fornece o identificador do cliente, o segredo do cliente e o id de cada conexão.
2. No Facilitu, em **Configurações → Instância**, preencha **Identificador do cliente** e **Segredo do cliente**, toque em **Salvar credenciais** e depois em **Testar conexão salva**.
3. Em **Contas**, toque em **Conectar banco** e informe o **Id do item**.

O Facilitu busca novidades todos os dias. O **Segredo do webhook** é opcional e só faz os dados chegarem antes.

Sem o Meu Pluggy, você pode criar contas manuais e importar extratos OFX ou CSV.

## 8. Coloque no celular e ligue os avisos

- **Android:** abra seu endereço no navegador, toque no menu e em **Instalar aplicativo** ou **Adicionar à tela inicial**.
- **iPhone:** abra no **Safari**, toque em **Compartilhar** e em **Adicionar à Tela de Início**. Abra sempre por esse ícone. No iPhone, os avisos só funcionam assim.

Depois, em **Configurações → Notificações**, ligue **Receber avisos neste aparelho** e toque em **Enviar aviso de teste**. Faça isso em cada aparelho.

De vez em quando o navegador troca o registro dos avisos por conta própria. Em alguns navegadores o Facilitu se registra de novo sozinho. Nos outros, os avisos voltam quando você abre o aplicativo. Se ficar muito tempo sem abrir e os avisos pararem, abra uma vez.

## No dia a dia

- **Atualizações** são instaladas às 3 horas, três dias depois de publicadas. Antes de cada uma, o servidor faz um backup. O site fecha por alguns instantes. Mude o horário ou desligue em **Instância**.
- **Se uma atualização falhar**, a versão anterior volta sozinha com os dados como estavam.
- **Uma vez por mês**, abra **Instância** e confira o último backup, o espaço livre e o histórico. Confira também os gastos no provedor.
- **Se a tela pedir um comando**, copie exatamente o que ela mostra e execute no servidor.
- **Os avisos do healthchecks.io** são importantes. Se chegar um, veja o histórico em **Instância**.

## Quando algo dá errado

### Meu endereço de internet mudou

O sinal é o comando `ssh` ficar parado e terminar com `timed out`. O Facilitu continua funcionando normalmente.

1. Descubra o endereço novo como na [parte 2](#2-libere-só-o-necessário-na-rede) e troque a regra da porta 22 no painel do provedor.
2. Entre pelo **console do provedor**, que não passa pela internet do servidor. Na OCI, abra a instância, procure **Console connection** e escolha **Launch Cloud Shell connection**. Aperte `Enter` e entre com o usuário `ubuntu` e a senha criada na parte 4.
3. Execute, com o endereço novo:

   ```sh
   sudo facilitu-host set-admin-network 203.0.113.7/32
   ```

4. Teste o `ssh` do seu computador.

Se você souber da mudança antes, por exemplo ao trocar de operadora, só é possível liberar o endereço novo pelo console. Por segurança, o servidor não deixa uma sessão bloquear a si mesma.

### O site mostra "O Facilitu está fora do ar e precisa de atenção"

Uma atualização falhou e a versão anterior também não abriu. **Nada foi apagado.** Não apague nada do Docker.

1. Veja se há espaço livre com `df -h /`. O uso precisa estar abaixo de 100%.
2. Execute `sudo facilitu-host recover`.
3. Se falhar de novo, reinicie o Docker com `sudo systemctl restart docker` e execute `sudo facilitu-host recover` mais uma vez.
4. Se ainda falhar, siga [Restaurar um backup](#restaurar-um-backup).

### Abrir um backup

Faça isto no seu computador, nunca no servidor.

1. Na Cloudflare, abra o bucket e a pasta `facilitu/daily`. Baixe o arquivo mais novo que termina em `.tar.zst.age` e que tenha ao lado outro de mesmo nome terminado em `.sha256`. Esse segundo arquivo indica que a cópia foi conferida.
2. Conecte o pen drive da chave e abra o arquivo:

   ```sh
   age -d -i CAMINHO/facilitu-backup.key -o facilitu.tar.zst ARQUIVO_BAIXADO.tar.zst.age
   tar -xf facilitu.tar.zst
   ```

   Se o `tar` reclamar do formato, execute `zstd -d facilitu.tar.zst` e depois `tar -xf facilitu.tar`.

3. O arquivo que interessa é `postgres/facilitu.dump`. Ele tem todos os seus dados **sem proteção**. Apague tudo o que foi aberto assim que terminar.

### Restaurar um backup

1. Envie o arquivo aberto para o servidor, a partir do seu computador:

   ```sh
   scp -i CAMINHO_DA_CHAVE_PRIVADA postgres/facilitu.dump ubuntu@IP_DO_SERVIDOR:
   ```

2. No servidor, restaure e apague o arquivo:

   ```sh
   sudo facilitu-host restore facilitu.dump
   rm facilitu.dump
   ```

O Facilitu volta como estava no dia do backup. **Os dados que estavam em uso não são apagados.** Eles ficam guardados no servidor, e as atualizações automáticas param até você decidir o que fazer com eles.

### Dados guardados no servidor

`sudo facilitu-host copies` mostra cada cópia, com um código.

- **Para voltar a uma cópia:** `sudo facilitu-host use-copy CODIGO`. Os dados em uso passam a ser uma cópia guardada, então dá para desfazer.
- **Para excluir uma cópia:** `sudo facilitu-host discard-copy CODIGO` mostra o que será perdido e o comando que confirma. **Depois de confirmar, não há volta.** Antes, confira no Facilitu se não falta nenhum lançamento.

### Perdi o servidor

1. Crie outro servidor e repita as partes 1 a 3, com o mesmo endereço.
2. Antes de instalar, recoloque as chaves guardadas. Cole em cada arquivo o conteúdo que está no gerenciador de senhas:

   ```sh
   sudo install -d -m 0755 /var/lib/facilitu
   sudo install -m 0600 /dev/null /var/lib/facilitu/instance.env
   sudo install -m 0600 /dev/null /var/lib/facilitu/backup.env
   sudo nano /var/lib/facilitu/instance.env
   sudo nano /var/lib/facilitu/backup.env
   ```

3. Instale como na parte 4, sem criar conta. Use a mesma versão de antes ou uma mais nova.
4. [Restaure o backup](#restaurar-um-backup) e entre com a sua senha de sempre.
5. Execute `sudo facilitu-host backup` para voltar a ter backup diário.

A restauração guarda como cópia o banco vazio da instalação nova. Exclua essa cópia para religar as atualizações automáticas.

Sem o `instance.env` guardado, os dados voltam, mas todos precisam entrar de novo, os códigos do aplicativo autenticador deixam de funcionar, os avisos precisam ser ligados outra vez e as credenciais do Pluggy precisam ser digitadas de novo.

## Quando pedir ajuda

Comece pelo mais simples: em **Instância**, use **Copiar registros** e mande para quem ajuda. Os registros não têm senhas nem dados financeiros. **Nunca envie** a chave do backup, o `instance.env`, o `backup.env`, a chave SSH nem capturas de tela com valores.

Se não resolver, há duas formas de dar acesso. Elas são muito diferentes.

### Acesso limitado

A pessoa entra no servidor com um usuário comum, que **não é administrador**. Ela não abre os arquivos de chaves, o banco de dados nem os contêineres, e não consegue iniciar conexões a partir do servidor. Serve para olhar o estado do sistema, como disco e memória. **Não serve para consertar** o que exige administrador: nesse caso, a pessoa diz o comando e você executa.

1. Peça a **chave pública** da pessoa (começa com `ssh-ed25519`) e o endereço IPv4 dela.
2. Libere a porta 22 para esse endereço no painel do provedor.
3. No servidor:

   ```sh
   echo 'CHAVE_PUBLICA_DA_PESSOA' > ajuda.pub
   sudo facilitu-host grant-support ajuda.pub ENDERECO_DA_PESSOA/32
   ```

   Ela entra com o usuário `facilitu-support`.

4. Quando terminar, execute `sudo facilitu-host revoke-support` e apague a regra no provedor. Mesmo que você esqueça, o acesso termina em uma hora ou quando o servidor reiniciar. A regra do provedor, não: apague você.

A revogação encerra os programas da pessoa e apaga o usuário e os arquivos dele. Se algo sobrar, o comando avisa.

### Ajuda completa de administrador

**A pessoa pode ver e copiar tudo:** dados financeiros, senhas do servidor, credenciais do banco e do armazenamento. Também pode mudar qualquer coisa. Não existe limite técnico nem forma de provar depois o que ela fez. Use só com alguém em quem você confiaria com o extrato aberto na mesa.

- **Prefira compartilhar a tela** em uma chamada. Você digita, a pessoa orienta, e você vê cada passo. Ela ainda vê o que aparecer na tela.
- **Se ela precisar entrar sozinha**, faça os passos do acesso limitado, que abrem a porta por uma hora, e autorize a chave dela no seu usuário administrador:

  ```sh
  echo 'CHAVE_PUBLICA_DA_PESSOA ajuda-temporaria' >> ~/.ssh/authorized_keys
  ```

  Ela entra com o usuário `ubuntu`. **Este acesso não termina sozinho.** Ao final, retire a chave, encerre o acesso e reinicie o servidor:

  ```sh
  sed -i '/ajuda-temporaria/d' ~/.ssh/authorized_keys
  sudo facilitu-host revoke-support
  sudo reboot
  ```

Se você deixar de confiar em alguém que teve acesso completo, retirar a chave não basta. Troque as credenciais do Pluggy e do armazenamento e instale em um servidor novo.

## Comandos do servidor

| Comando                                         | O que faz                                               |
| ----------------------------------------------- | ------------------------------------------------------- |
| `sudo facilitu-host start`                      | liga o Facilitu                                         |
| `sudo facilitu-host backup`                     | faz um backup agora e deixa o diário ligado             |
| `sudo facilitu-host recover`                    | volta à versão anterior depois de uma falha             |
| `sudo facilitu-host restore ARQUIVO`            | restaura um backup aberto                               |
| `sudo facilitu-host copies`                     | lista os dados guardados no servidor                    |
| `sudo facilitu-host use-copy CODIGO`            | volta a uma cópia guardada                              |
| `sudo facilitu-host discard-copy CODIGO`        | mostra o que uma cópia tem e como excluí-la             |
| `sudo facilitu-host set-admin-network ENDERECO` | muda o endereço que pode entrar por SSH                 |
| `sudo facilitu-host firewall`                   | aplica o firewall de novo, se você mudar a porta do SSH |
| `sudo facilitu-host install-files`              | atualiza a instalação, quando a tela pedir              |
| `sudo facilitu-host grant-support` / `revoke-support` | abre e encerra o acesso limitado                  |

O instalador, os comandos e as mensagens do servidor estão em inglês.
