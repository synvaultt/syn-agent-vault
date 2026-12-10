# Comece aqui: Syn Agent Vault no Claude Code

## 1. Antes de abrir o Claude Code (cerca de 15 min)
1. Inscreva-se no **Long Tail** pela Superteam Earn (trilha AI Agents).
2. Peça a chave gratuita da CoinGecko pelo formulário **tally.so/r/4arjxO**. **O prazo para pedir é 12/dez.**
3. Gere uma chave da Anthropic API, que o agente vai usar, em console.anthropic.com.
4. Crie uma pasta `syn-agent-vault`, descompacte este kit dentro dela e abra o terminal nessa pasta.
5. Confira as ferramentas:
   - `solana --version`
   - `anchor --version`
   - `node -v`

   Se faltar alguma, peça ao Claude Code: "instala o Solana CLI e o Anchor no meu Mac".
6. Opcional, mas ajuda muito: siga o guia "Build with AI → Claude Code" da CoinGecko para instalar as skills e o MCP da CoinGecko.

## 2. Primeiro prompt (cole no Claude Code)
> Leia o CLAUDE.md. Vamos construir o Syn Agent Vault para o hackathon Long Tail, trilha AI Agents, prazo 15/dez 23:59 UTC. Comece criando o repositório (git init, .gitignore com .env ANTES do primeiro commit, .env.example) e o programa Anchor `syn_vault` com todas as instruções e os testes de cada código de motivo. Rode os testes até passarem. Depois faça o deploy na devnet e me mostre o program ID. Me pergunte antes de qualquer coisa que gaste SOL real ou exponha chaves.

## 3. Plano por dia
| Dia | Entrega |
|---|---|
| **Qua 9** | Repo, programa Anchor com testes passando, deploy na devnet |
| **Qui 10** | Oráculo da CoinGecko com assinatura ed25519, script de setup da devnet (mint de teste, cofre, fundos) |
| **Sex 11** | Agente de IA com as ferramentas e os 5 cenários rodando contra a devnet |
| **Sáb 12** | App no visual do Syn (overview, feed do agente, política, mercado) e deploy na Vercel |
| **Dom 13** | README com prints, ensaio da demo, gravação do vídeo |
| **Seg 14** | Folga para bugs. Começar o app Seeker só se tudo acima estiver pronto |
| **Ter 15** | Submeter **até as 18h de Brasília**, longe do limite das 20:59 |

## 4. Prompts úteis
- "Rode o cenário injection e me mostre o link do explorer da transação bloqueada."
- "Confira se não tem nenhuma chave no histórico do git."
- "Escreva o README seguindo a checklist do CLAUDE.md."
- "Grave a demo: abra o app, rode os cenários em sequência e salve um vídeo de no máximo 3 minutos."

Quando o app estiver no ar, me manda o link aqui. Eu faço o pitch, o vídeo narrado e o texto da submissão, como fizemos no OKX.
