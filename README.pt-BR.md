# Nearhand

*[Read in English](README.md)*

Acesso remoto simples para Windows. Veja a tela de outro PC e use o mouse e o teclado dele, sem login, sem conta e sem servidor próprio. Os dois PCs conversam direto um com o outro.

![Uma sessão remota](docs/session.png)

## O que ele faz

### Controle remoto
- **Tela, mouse e teclado**, com troca de monitor, tela cheia e qualidade que se ajusta à rede e a um PC mais lento.
- **Alt+Tab, Win e Print Screen vão para o outro PC** enquanto a tela dele estiver em uso. Eles também estão no menu *Teclas*.
- **Arquivos** nos dois sentidos, e **textos e imagens copiados** passando de um PC para o outro, inclusive prints (dá para desligar). Arraste arquivos para a tela remota e eles caem na pasta ou na área de trabalho onde você soltar.
- **Cliques e teclas rápidos**: cada um vai por dois caminhos, então um pacote perdido não atrasa nada.
- **Reconecta sozinho** quando a conexão cai.

### Segurança
- **PC novo precisa de aprovação**: uma senha de uso único aparece no PC acessado. Antes disso, nada é mostrado.
- **Código do celular** (opcional): cada conexão pede 6 números de um app autenticador, como o Google Authenticator, com códigos de reserva para o caso de perder o celular.
- **Sempre visível**: um painel lateral mostra quem está conectado e desde quando. Ele recolhe para uma orelhinha vermelha, mas nunca some.
- **Histórico de acessos**, inclusive das tentativas barradas.
- **Encerra sessões esquecidas** depois de um tempo sem uso.

| Aprovando um PC novo | Sendo controlado |
| --- | --- |
| ![Senha de uso único](docs/approve.png) | ![Painel lateral](docs/panel.png) |

### Aplicativo
- Computadores salvos: digite o código uma vez e depois é um clique.
- Português, inglês, espanhol, chinês e russo, seguindo o Windows ou a sua escolha.
- Escuro por padrão, com modo claro.
- Minimiza para a bandeja e pode iniciar com o Windows.

| Seus computadores | Código do celular |
| --- | --- |
| ![Tela inicial](docs/home.png) | ![Ligando o código do celular](docs/phone-code.png) |

## Instalar

Baixe da versão mais recente:

- `Nearhand-Setup-<versão>.exe`: instalador. Você escolhe o idioma e a pasta. Melhor para o PC que você quer acessar.
- `Nearhand-Portable-<versão>.exe`: roda sem instalar. Melhor para o PC de onde você acessa.

Os arquivos não têm assinatura digital, então o Windows pode avisar que o app é desconhecido.

Depois, no PC que você quer acessar, copie o código de acesso de 12 caracteres. No outro PC, digite em *Acessar outro computador*.

## Como funciona

1. Os dois PCs calculam, a partir do código, um endereço secreto e uma chave (PBKDF2, 600 mil voltas). O código em si nunca é enviado.
2. Eles trocam recados cifrados (AES-256-GCM) nesse endereço, por servidores públicos Nostr. O servidor vê endereços de internet, horários e bytes sem sentido, não o código nem o conteúdo.
3. Abre-se uma conexão WebRTC direta entre os PCs, cifrada de ponta a ponta. Tela, comandos e arquivos vão por ela, não pelos servidores.
4. O PC acessado confere a chave própria do outro (Ed25519), presa àquela conexão, e pede a senha de uso único ou o código do celular quando for o caso.

Códigos e chaves ficam cifrados pelo Windows. O histórico e o registro de desempenho ficam só no PC, têm tamanho limitado e nunca guardam a tela, teclas, nada do que foi copiado, senhas ou códigos.

## Limites

- Redes que bloqueiam a conexão direta precisam de um servidor TURN, em *Configurações > Rede*.
- A tela de bloqueio do Windows, os pedidos de administrador (UAC) e de senha e os programas abertos como administrador não podem ser controlados. Um aviso explica enquanto durar. Deixe o PC acessado ligado e desbloqueado.
- Quem usa um PC já aprovado entra com um clique, a menos que o código do celular esteja ligado. Bloqueie esse PC ao sair.
- O código não foi revisado por um especialista em segurança.
- Só Windows x64.

## Licença

[MIT](LICENSE) © AjKaBaL

## Créditos

Um projeto pessoal de [AjKaBaL](https://github.com/AjKaBaL).
