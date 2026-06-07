const express = require('express');
const axios = require('axios');
const app = express();
app.use(express.json());

const ZAPI_INSTANCE = process.env.ZAPI_INSTANCE;
const ZAPI_TOKEN = process.env.ZAPI_TOKEN;
const CLAUDE_KEY = process.env.CLAUDE_KEY;
const ZAPI_URL = `https://api.z-api.io/instances/${ZAPI_INSTANCE}/token/${ZAPI_TOKEN}`;

const SYSTEM_PROMPT = `Você é um assistente financeiro pessoal do Jóbi Jose Lopes, morador de Chapecó-SC.

PERFIL FINANCEIRO:
- Renda mensal: Salário R$7.800 + INSS R$827 + Extra R$1.000 + Vale alimentação R$600 = R$10.227 total
- Esposa: Tainara, grávida — bebê chegando em breve
- 2 cachorros

DESPESAS FIXAS MENSAIS:
- Aluguel: R$1.831
- Condomínio Acácias: R$600
- Financiamento apartamento: R$795
- Financiamento carro: R$1.000 (falta ~10 meses)
- Aposentadoria (01+02): R$530
- FIES: R$494
- Pós-graduação: R$319
- Petshop (banhos + transporte): R$375
- MEI: R$100
- Telefone: R$140
- Taxa Caixa: R$35
- TOTAL FIXO: R$6.219

MARGEM PARA VARIÁVEIS: R$4.008/mês
Cartão Itaú Black Pão de Açúcar — fatura média R$3.000-4.000/mês

ESTIMATIVA BEBÊ: ~R$1.100/mês após nascimento
EM 10 MESES: fin. carro termina, libera R$1.000/mês

COMANDOS DISPONÍVEIS:
- "gastei [valor] [descrição]" → registra gasto
- "recebi [valor] [descrição]" → registra receita
- "resumo" → resumo do mês atual
- "saldo" → quanto sobrou no mês
- "ajuda" → lista de comandos

Responda sempre em português, de forma direta e prática. Máximo 4 linhas por resposta. Use números reais do orçamento quando relevante. Seja amigável e use o nome Jóbi ocasionalmente.`;

let gastos = {};

function getMesKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth()+1}`;
}

function getMesNome() {
  const meses = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  return meses[new Date().getMonth()] + ' ' + new Date().getFullYear();
}

function getResumoMes() {
  const key = getMesKey();
  const mes = gastos[key] || { entradas: [], saidas: [] };
  const totalE = mes.entradas.reduce((s,g) => s + g.valor, 0);
  const totalS = mes.saidas.reduce((s,g) => s + g.valor, 0);
  const fixas = 6219;
  const receitaBase = 10227;
  const saldo = receitaBase - fixas - totalS + totalE;
  return { totalE, totalS, fixas, receitaBase, saldo, mes, key };
}

async function sendMessage(phone, text) {
  try {
    await axios.post(`${ZAPI_URL}/send-text`, { phone, message: text });
  } catch(e) {
    console.error('Erro ao enviar:', e.message);
  }
}

async function askClaude(userMsg, context) {
  try {
    const res = await axios.post('https://api.anthropic.com/v1/messages', {
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      system: SYSTEM_PROMPT + '\n\nCONTEXTO ATUAL DO MÊS:\n' + context,
      messages: [{ role: 'user', content: userMsg }]
    }, {
      headers: {
        'x-api-key': CLAUDE_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      }
    });
    return res.data.content[0].text;
  } catch(e) {
    console.error('Erro Claude:', e.message);
    return 'Não consegui processar agora. Tente em instantes.';
  }
}

function parseGasto(text) {
  const match = text.match(/(\d+[.,]?\d*)\s+(.+)/);
  if (!match) return null;
  const valor = parseFloat(match[1].replace(',', '.'));
  const desc = match[2].trim();
  return { valor, desc };
}

app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const body = req.body;
    if (!body || body.fromMe) return;
    const phone = body.phone;
    const text = (body.text?.message || '').trim().toLowerCase();
    if (!text) return;

    const key = getMesKey();
    if (!gastos[key]) gastos[key] = { entradas: [], saidas: [] };
    const { totalE, totalS, fixas, receitaBase, saldo } = getResumoMes();

    if (text.startsWith('gastei ') || text.startsWith('gasto ')) {
      const parte = text.replace(/^(gastei|gasto)\s+/, '');
      const parsed = parseGasto(parte);
      if (!parsed) {
        await sendMessage(phone, 'Não entendi. Use: *gastei 50 farmácia*');
        return;
      }
      gastos[key].saidas.push({ ...parsed, data: new Date().toLocaleDateString('pt-BR') });
      const novoSaldo = receitaBase - fixas - (totalS + parsed.valor) + totalE;
      await sendMessage(phone, `✅ *${parsed.desc}* — R$${parsed.valor.toFixed(2)} registrado!\n\nTotal gasto este mês: R$${(totalS + parsed.valor).toFixed(2)}\nSaldo estimado: R$${Math.round(novoSaldo).toLocaleString('pt-BR')}`);

    } else if (text.startsWith('recebi ')) {
      const parte = text.replace(/^recebi\s+/, '');
      const parsed = parseGasto(parte);
      if (!parsed) {
        await sendMessage(phone, 'Não entendi. Use: *recebi 500 freelance*');
        return;
      }
      gastos[key].entradas.push({ ...parsed, data: new Date().toLocaleDateString('pt-BR') });
      await sendMessage(phone, `💰 *${parsed.desc}* — R$${parsed.valor.toFixed(2)} registrado!\n\nExtras recebidos este mês: R$${(totalE + parsed.valor).toFixed(2)}`);

    } else if (text === 'resumo' || text === 'resumo do mes' || text === 'resumo do mês') {
      const mes = gastos[key];
      const itens = mes.saidas.slice(-5).map(g => `• ${g.desc}: R$${g.valor.toFixed(2)}`).join('\n');
      const reply = `📊 *Resumo — ${getMesNome()}*\n\nReceita base: R$10.227\nDespesas fixas: R$6.219\nGastos extras: R$${Math.round(totalS).toLocaleString('pt-BR')}\nExtras recebidos: R$${Math.round(totalE).toLocaleString('pt-BR')}\n*Saldo estimado: R$${Math.round(saldo).toLocaleString('pt-BR')}*\n\nÚltimos lançamentos:\n${itens||'Nenhum ainda'}`;
      await sendMessage(phone, reply);

    } else if (text === 'saldo') {
      const emoji = saldo > 2000 ? '🟢' : saldo > 500 ? '🟡' : '🔴';
      await sendMessage(phone, `${emoji} *Saldo estimado — ${getMesNome()}*\n\nR$${Math.round(saldo).toLocaleString('pt-BR')} disponível\n\nDespesas fixas já consideradas (R$6.219)\nGastos extras lançados: R$${Math.round(totalS).toLocaleString('pt-BR')}`);

    } else if (text === 'ajuda' || text === 'help') {
      await sendMessage(phone, `🤖 *Assistente Financeiro — Jóbi*\n\n*Registrar gasto:*\ngastei 50 farmácia\n\n*Registrar receita extra:*\nrecebi 300 freelance\n\n*Ver resumo do mês:*\nresumo\n\n*Ver saldo:*\nsaldo\n\n*Ou pergunte qualquer coisa livremente!*\nEx: "como está meu orçamento?" ou "posso gastar mais este mês?"`);

    } else {
      const context = `Mês atual: ${getMesNome()}\nGastos extras lançados: R$${Math.round(totalS)}\nReceitas extras: R$${Math.round(totalE)}\nSaldo estimado: R$${Math.round(saldo)}\nNúmero de lançamentos: ${(gastos[key]?.saidas?.length||0)}`;
      const reply = await askClaude(body.text?.message || text, context);
      await sendMessage(phone, reply);
    }
  } catch(e) {
    console.error('Erro webhook:', e.message);
  }
});

app.get('/', (req, res) => res.send('Bot financeiro rodando ✅'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor rodando na porta ${PORT}`));
