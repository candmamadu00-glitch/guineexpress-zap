// Silencia spam interno de Bad MAC do libsignal sem ocultar erros reais
const _origConsoleError = console.error;
console.error = (...args) => {
    const first = args[0] ? String(args[0]) : '';
    if (first.includes('Session error:Error: Bad MAC') || first.includes('Failed to decrypt message with any known session')) {
        return;
    }
    _origConsoleError.apply(console, args);
};

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const pino = require('pino');
const qrcode = require('qrcode');
const fs = require('fs');
const path = require('path');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = require('@whiskeysockets/baileys');

const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const PORT = process.env.PORT || 3001;
const ZAP_SECRET = process.env.ZAP_SECRET || '5800991m@Mm12345';

// 🟢 USA A PASTA PERMANENTE /data SE EXISTIR NO RENDER
const authDir = fs.existsSync('/data') ? '/data' : __dirname;
const authPath = path.join(authDir, 'sessao_zap');

if (!fs.existsSync(authPath)) {
    fs.mkdirSync(authPath, { recursive: true });
}

let sock = null;
let qrCodeData = null;
let isConnecting = false;
let lastConnectionDebug = 'iniciando';

async function getSafeWaVersion() {
    try {
        const res = await fetch('https://web.whatsapp.com/sw.js', {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
            }
        });
        const text = await res.text();
        const match = text.match(/"client_revision":(\d+)/);
        if (match && match[1]) {
            return [2, 3000, Number(match[1])];
        }
    } catch (_) {}
    try {
        const { version } = await fetchLatestBaileysVersion();
        return version;
    } catch (_) {
        return [2, 3000, 1027934701];
    }
}
let connectWatchdog = null;

// Middleware de Segurança
const verifyToken = (req, res, next) => {
    const bearerHeader = req.headers['authorization'];
    if (bearerHeader && bearerHeader.split(' ')[1] === ZAP_SECRET) {
        next();
    } else {
        res.status(403).json({ error: 'Acesso negado. Token inválido.' });
    }
};

async function iniciarZap() {
    if (isConnecting) return;
    isConnecting = true;

    try {
        const { state, saveCreds } = await useMultiFileAuthState(authPath);
        const { version } = await fetchLatestBaileysVersion();

        console.log(`📡 Conectando WhatsApp v${version.join('.')}`);

        sock = makeWASocket({
            version,
            auth: state,
            printQRInTerminal: false,
            logger: pino({ level: 'silent' }),
            browser: ['Ubuntu', 'Chrome', '22.04.4'],
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 0,
            keepAliveIntervalMs: 25000,
            syncFullHistory: false,
            markOnlineOnConnect: true
        });

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;
            
            if (qr) {
                console.log("⚡ QR Code gerado com sucesso!");
                qrCodeData = await qrcode.toDataURL(qr);
            }

            if (connection === 'close') {
                isConnecting = false;
                const status = lastDisconnect?.error?.output?.statusCode;
                lastConnectionDebug = `fechado_status_${status || 'desconhecido'}_${lastDisconnect?.error?.message || ''}`;
                console.log(`⚠️ Conexão perdida (Status: ${status || 'desconhecido'}). Reconectando...`);
                qrCodeData = null;
                sock = null;
                
                // Se a sessão foi deslogada no celular (401, 403, 501), limpa credenciais
                const sessaoInvalida = [401, 403, 405, 501, DisconnectReason.loggedOut].includes(status);
                if (sessaoInvalida) {
                    console.log("❌ Sessão revogada. Limpando credenciais antigas...");
                    if (fs.existsSync(authPath)) {
                        fs.rmSync(authPath, { recursive: true, force: true });
                    }
                }
                
                setTimeout(iniciarZap, 5000);
            } else if (connection === 'open') {
                isConnecting = false;
                console.log('✅ SISTEMA ZAP ONLINE E PRONTO NO RENDER!');
                qrCodeData = null;
            }
        });
    } catch (err) {
        isConnecting = false;
        console.error("❌ Erro ao inicializar o Baileys:", err.message);
        setTimeout(iniciarZap, 5000);
    }
}

// ROTA: Enviar Mensagem (Com verificação real de JID)
app.post('/api/enviar', verifyToken, async (req, res) => {
    if (!sock || !sock.user) {
        return res.status(503).json({ success: false, status: 'offline', error: 'WhatsApp não está conectado' });
    }

    const { numero, arquivoBase64, tipo, texto, fileName, legenda, mimetype } = req.body;
    
    if (!numero) {
        return res.status(400).json({ success: false, error: 'Número não fornecido' });
    }

    let numLimpo = numero.replace(/\D/g, '');

    try {
        if (!global.jidCache) global.jidCache = new Map();
        let targetJid = null;
        const cached = global.jidCache.get(numLimpo);
        if (cached && (Date.now() - cached.ts) < 86400000) {
            targetJid = cached.jid;
        } else {
            const [resultado] = await sock.onWhatsApp(numLimpo);
            if (!resultado || !resultado.exists) {
                console.log(`❌ [ZAP] Número ${numLimpo} não tem conta no WhatsApp.`);
                return res.status(404).json({ success: false, error: 'Número não encontrado no WhatsApp' });
            }
            targetJid = resultado.jid;
            global.jidCache.set(numLimpo, { jid: targetJid, ts: Date.now() });
        }

        if (tipo === 'documento' && arquivoBase64) {
            const buffer = Buffer.from(arquivoBase64, 'base64');
            await sock.sendMessage(targetJid, { 
                document: buffer, 
                mimetype: mimetype || 'application/pdf', 
                fileName: fileName || 'Comprovante.pdf', 
                caption: legenda || '' 
            });
            console.log(`📄 [ZAP] Documento entregue em: ${targetJid}`);
        } else if (tipo === 'texto') {
            await sock.sendMessage(targetJid, { text: texto });
            console.log(`💬 [ZAP] Texto entregue em: ${targetJid}`);
        }

        res.json({ success: true, status: 'sent' });
    } catch (e) {
        console.error("❌ Erro no envio via WhatsApp:", e.message);
        res.status(500).json({ success: false, error: e.message });
    }
});
// ROTA: Checar Status
app.get('/api/status', verifyToken, (req, res) => {
    if (sock && sock.user) return res.json({ status: 'online' });
    if (qrCodeData) return res.json({ status: 'aguardando_qr', qr: qrCodeData });
    res.json({ status: 'inicializando', debug: lastConnectionDebug });
});
// Adicione esta rota no código do microserviço do WhatsApp (porta 3001)
app.get('/api/reset-session', verifyToken, (req, res) => {
    try {
        if (sock) {
            sock.ws.close();
            sock = null;
        }
        if (fs.existsSync(authPath)) {
            fs.rmSync(authPath, { recursive: true, force: true });
        }
        res.json({ success: true, message: "Sessão apagada. Um novo QR Code será gerado em instantes." });
        setTimeout(iniciarZap, 3000); // Reinicia o motor
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});
app.listen(PORT, () => {
    console.log(`🚀 Microserviço do WhatsApp rodando na porta ${PORT}`);
    iniciarZap();
});