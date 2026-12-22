# Instalar o Facilitu em um servidor Ubuntu

Este guia vai da criação do servidor ao uso no celular, com HTTPS, firewall, atualizações e backup fora do servidor. O programa vem das [versões publicadas](https://github.com/jonasbpa/facilitu/releases), e o atualizador confere a origem de cada nova versão antes de instalar.

Nos comandos, troque o que está em MAIÚSCULAS pelos seus valores.

## O que preparar

- Um domínio seu, com acesso às configurações de DNS. Quem controla o DNS pode apontar o endereço para outro servidor e obter um certificado válido para ele. Trocar de endereço depois exige cadastrar as chaves de acesso e ligar os avisos outra vez.
- Um gerenciador de senhas para as chaves do servidor.
- Dois lugares separados e fora da internet, como dois pen drives, para a chave do backup.
- Um armazenamento para os backups. Este guia usa o Cloudflare R2.

## 1. Crie o servidor

Você precisa de um servidor só para o Facilitu, com **Ubuntu 24.04** (amd64 ou arm64), 2 CPUs, 4 GB de memória e 40 GB de disco. Em qualquer provedor, crie o servidor e siga para a parte 2. Os passos abaixo são para a Oracle Cloud (OCI). O instalador ainda não foi testado em um servidor ARM64 real da Oracle.

1. Abra uma conta em [oracle.com/cloud](https://www.oracle.com/cloud/) e escolha **Brazil East (São Paulo)** ou **Brazil Southeast (Vinhedo)** como região principal. Ela não pode ser trocada depois.
2. Mude a conta para **Pay As You Go**. Há uma cota gratuita por mês, mas **o que passar dela é cobrado**.
3. Em **Billing & Cost Management → Budgets**, crie um orçamento mensal baixo com alerta de **gasto real** para o seu e-mail. O alerta só avisa. Ele não impede a cobrança.
4. Em **Compute → Instances**, crie uma instância com:
   - imagem **Canonical Ubuntu 24.04**, versão para Arm (aarch64);
   - formato **VM.Standard.A1.Flex**, com 2 OCPUs e 12 GB de memória;
   - disco de inicialização de 50 GB;
   - uma rede com sub-rede pública e um endereço IPv4 público.
5. Na criação, a Oracle oferece um par de chaves SSH. Baixe a **chave privada** e guarde uma cópia no gerenciador de senhas.
6. Anote o **endereço IP público** da instância.

Confira a [cota gratuita atual](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) antes de criar. Ela vale para a conta toda. Se a Oracle disser que não há capacidade, tente mais tarde ou use outro provedor.

## 2. Libere só o necessário na rede

1. Descubra o endereço IPv4 da sua internet em um site como [ifconfig.me](https://ifconfig.me). Escreva `/32` depois dele, por exemplo `203.0.113.7/32`. Este é o seu **endereço de administração**: só dele será possível entrar no servidor.
2. Na OCI, abra a rede da instância e a **Security List** da sub-rede. Deixe apenas estas entradas:

   | Origem                        | Protocolo | Porta | Para quê                   |
   | ----------------------------- | --------- | ----- | -------------------------- |
   | `0.0.0.0/0`                   | TCP       | 80    | emitir o certificado       |
   | `0.0.0.0/0`                   | TCP       | 443   | abrir o Facilitu           |
   | seu endereço de administração | TCP       | 22    | administrar o servidor     |

3. Apague a regra que libera a porta 22 para `0.0.0.0/0`, se existir. Pode manter as regras de ICMP. Em outro provedor, faça o mesmo no firewall do painel dele.

O endereço da internet de casa costuma mudar. Se um dia o servidor parar de aceitar você, veja [Meu endereço de internet mudou](#meu-endereço-de-internet-mudou).

## 3. Aponte o endereço

No DNS do seu domínio, crie um registro do tipo **A** com o nome escolhido, por exemplo `financas.seudominio.com.br`, apontando para o IP público do servidor. Não crie registro **AAAA**. Se o seu serviço de DNS tiver a opção de proxy (a nuvem laranja da Cloudflare), deixe **desligada**.

## 4. Instale

1. Entre no servidor. O usuário é `ubuntu` na Oracle.

   ```sh
   ssh -i CAMINHO_DA_CHAVE_PRIVADA ubuntu@IP_DO_SERVIDOR
   ```

2. Crie uma senha para o usuário `ubuntu` e guarde-a no gerenciador. Ela serve para entrar pelo console do provedor se o SSH falhar. Nas imagens oficiais do Ubuntu para nuvem, o SSH aceita só a chave. Em outras, ele pode aceitar também senhas. Nesse caso, o instalador avisa no final e mostra como deixar só a chave.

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

1. No servidor, mostre o código de configuração. Quem o usar primeiro vira proprietário da instância.

   ```sh
   sudo cat /var/lib/facilitu/bootstrap-token
   ```

2. Abra `https://financas.seudominio.com.br`, escolha **Criar conta** e cole o código em **Código de configuração**.
3. Depois de entrar, apague o código do servidor:

   ```sh
   sudo facilitu-host finish-setup
   ```

As outras pessoas entram por convite, em **Configurações**. Só o proprietário vê a tela **Instância**.

## 6. Ligue o backup

Faça esta parte **antes** de conectar bancos. Sem backup configurado, as atualizações não são instaladas.

O servidor criptografa cada backup e o envia para o seu armazenamento. Só a **chave do backup** abre as cópias, e ela não fica no servidor.

### Crie a chave, no seu computador

1. Instale o programa `age`, versão 1.3 ou mais nova. No Windows, execute `winget install FiloSottile.age` e abra o PowerShell de novo. No Mac, execute `brew install age zstd`.
2. Crie a chave e mostre a parte pública, que começa com `age1pq1`:

   ```sh
   age-keygen -pq -o facilitu-backup.key
   age-keygen -y facilitu-backup.key
   ```

3. Copie o arquivo `facilitu-backup.key` para os **dois lugares separados**. Abra cada cópia para conferir e depois apague o arquivo do computador. **Sem essa chave, não há como abrir os backups.**

### Crie o armazenamento, na Cloudflare

1. Crie uma conta em [cloudflare.com](https://www.cloudflare.com), ative o **R2** e crie um bucket privado, por exemplo `facilitu-backup`.
2. Nas configurações do bucket, em **Object lifecycle rules**, crie três regras para apagar cópias antigas:

   | Prefixo             | Apagar depois de |
   | ------------------- | ---------------- |
   | `facilitu/daily/`   | 7 dias           |
   | `facilitu/weekly/`  | 28 dias          |
   | `facilitu/monthly/` | 184 dias         |

3. Em **Manage R2 API Tokens**, crie um token **Object Read & Write** só para esse bucket. Guarde o **Access Key ID**, a **Secret Access Key** e o endereço que termina em `.r2.cloudflarestorage.com`.
4. Crie uma conta em [healthchecks.io](https://healthchecks.io) e um check com período de 1 dia e tolerância de 2 horas. Copie o endereço de ping. Ele avisa por e-mail se um backup falhar ou não acontecer.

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

O backup contém os dados, mas não as chaves do servidor. Guarde o conteúdo inteiro destes dois arquivos no gerenciador de senhas.

```sh
sudo cat /var/lib/facilitu/instance.env
sudo cat /var/lib/facilitu/backup.env
```

### Teste a volta

Faça o passo a passo de [Abrir um backup](#abrir-um-backup) até aparecer o arquivo `facilitu.dump`. Isso confirma que a chave guardada abre a cópia. Depois, apague os arquivos abertos.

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
- **Se a tela Instância mostrar um comando**, execute-o no servidor. Algumas partes da instalação só mudam assim.
- **Se chegar um aviso do healthchecks.io**, veja o histórico em **Instância**.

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

Uma atualização falhou e a versão anterior também não abriu. **Nada foi apagado.** Não apague os volumes do Docker.

1. Veja se há espaço livre com `df -h /`. O uso precisa estar abaixo de 100%.
2. Execute `sudo facilitu-host recover`.
3. Se falhar de novo, reinicie o Docker com `sudo systemctl restart docker` e execute `sudo facilitu-host recover` mais uma vez.
4. Se ainda falhar, siga [Restaurar um backup](#restaurar-um-backup).

### Abrir um backup

Faça isto no seu computador, nunca no servidor.

1. Na Cloudflare, abra o bucket e a pasta `facilitu/daily`. Baixe o arquivo mais novo que termina em `.tar.zst.age` e que tenha ao lado outro de mesmo nome terminado em `.sha256`. Esse segundo arquivo indica que a cópia foi conferida.
2. Abra o arquivo com a chave do backup:

   ```sh
   age -d -i CAMINHO/facilitu-backup.key -o facilitu.tar.zst ARQUIVO_BAIXADO.tar.zst.age
   tar -xf facilitu.tar.zst
   ```

   Se o `tar` reclamar do formato, execute `zstd -d facilitu.tar.zst` e depois `tar -xf facilitu.tar`.

3. O arquivo que interessa é `postgres/facilitu.dump`. Ele não está criptografado. Apague os arquivos abertos quando terminar.

### Restaurar um backup

1. Envie o arquivo aberto para o servidor, a partir do seu computador:

   ```sh
   scp -i CAMINHO_DA_CHAVE_PRIVADA postgres/facilitu.dump ubuntu@IP_DO_SERVIDOR:
   ```

2. No servidor, restaure e apague o arquivo:

   ```sh
   sudo facilitu-host restore "$HOME/facilitu.dump"
   rm "$HOME/facilitu.dump"
   ```

O Facilitu volta como estava no dia do backup. **Os dados que estavam em uso não são apagados.** Eles ficam guardados no servidor, e as atualizações automáticas param até você decidir o que fazer com eles.

### Dados guardados no servidor

`sudo facilitu-host copies` mostra cada cópia, com um código.

- **Para voltar a uma cópia:** `sudo facilitu-host use-copy CODIGO`. Os dados em uso passam a ser uma cópia guardada, então dá para desfazer.
- **Para excluir uma cópia:** `sudo facilitu-host discard-copy CODIGO` mostra o que será perdido e o comando que confirma. **Depois de confirmar, não há volta.** Antes, confira no Facilitu se falta algum lançamento.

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

## Suporte

Para pedir ajuda, comece por **Copiar registros**, em **Instância**. Os registros não têm senhas nem dados financeiros. Você pode usar as [perguntas e respostas](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) do projeto.

### Acesso limitado

O usuário `facilitu-support` serve para diagnóstico, como ver disco e memória. Ele não tem `sudo`, não abre os arquivos de chaves, o banco de dados nem os contêineres e não inicia conexões a partir do servidor. O que exige administrador, você executa.

1. Peça a **chave pública** de quem vai dar suporte (começa com `ssh-ed25519`) e o endereço IPv4.
2. Libere a porta 22 para esse endereço no firewall do provedor.
3. No servidor:

   ```sh
   echo 'CHAVE_PUBLICA' > suporte.pub
   sudo facilitu-host grant-support suporte.pub ENDERECO_IPV4/32
   ```

4. Quando terminar, execute `sudo facilitu-host revoke-support` e apague a regra no provedor.

O acesso termina sozinho em uma hora ou quando o servidor reiniciar. A regra do provedor continua até você apagar. A revogação encerra os programas do usuário e apaga a conta e os arquivos dele. Se algo sobrar, o comando avisa.

### Acesso de administrador

O limite de uma hora vale só para o usuário `facilitu-support`. Se você autorizar uma chave no seu usuário administrador, ela continua valendo até você retirá-la, e o firewall do servidor só aceita SSH do endereço de administração e do endereço liberado por `grant-support`. `revoke-support` não retira essa chave.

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
