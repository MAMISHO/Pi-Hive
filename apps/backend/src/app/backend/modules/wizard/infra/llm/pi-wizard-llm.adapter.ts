import { BadRequestException, Injectable } from '@nestjs/common';
import { IWizardLlmPort } from '../../domain/ports/wizard-llm.port.js';
import { WizardMessage } from '../../domain/models/wizard-chat.interface.js';
import { AppSettingsService } from '../../../app-settings/app-settings.service.js';

@Injectable()
export class PiWizardLlmAdapter implements IWizardLlmPort {
  constructor(private readonly appSettings: AppSettingsService) {}

  async chat(messages: WizardMessage[], systemPrompt?: string): Promise<string> {
    const config = await this.appSettings.getWizardConfig();
    const modelKey = config.model;

    if (!modelKey || modelKey.trim() === '') {
      throw new BadRequestException(
        'No se ha configurado ningún modelo para el Wizard. Por favor, configura un modelo en la Configuración General de Pi-Hive antes de utilizar el chat del asistente.'
      );
    }

    // Parsear provider/modelId, ej: "anthropic/claude-3-5-sonnet" o "openai/gpt-4o"
    let provider = 'anthropic';
    let modelId = modelKey;
    if (modelKey.includes('/')) {
      const parts = modelKey.split('/');
      provider = parts[0];
      modelId = parts.slice(1).join('/');
    }

    const thinkingLevel = config.thinkingLevel || 'off';
    const agentDir = await this.appSettings.resolvePiAgentDir();

    try {
      const pi = await import('@earendil-works/pi-coding-agent') as any;
      const cwd = process.cwd();
      
      // 1. Cargar servicios y SessionManager en memoria para el wizard
      const settingsManager = pi.SettingsManager?.create ? pi.SettingsManager.create(cwd, agentDir) : undefined;
      let rt: any = null;
      if (typeof pi.createAgentSessionServices === 'function') {
        const services = await pi.createAgentSessionServices({ cwd, agentDir, settingsManager });
        rt = services?.modelRuntime;
      } else if (pi.ModelRuntime) {
        rt = await pi.ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false, agentDir });
      }

      if (!rt) {
        throw new Error('No se pudo inicializar ModelRuntime desde @earendil-works/pi-coding-agent');
      }

      const model = rt.getModel?.(provider, modelId) ?? rt.getPhysicalModel?.(provider, modelId);
      if (!model) {
        throw new Error(`Modelo no encontrado en Pi runtime: ${provider}/${modelId}`);
      }

      const sessionManager = pi.SessionManager?.inMemory ? pi.SessionManager.inMemory() : undefined;
      const sessionOpts: any = {
        sessionManager,
        cwd,
        agentDir,
        tools: [],
        customTools: [],
        modelRuntime: rt,
        model,
      };

      const created = await pi.createAgentSession(sessionOpts);
      const session = created?.session || created;

      if (!session || typeof session.prompt !== 'function') {
        throw new Error('No se pudo inicializar una sesión válida con método prompt() en @earendil-works/pi-coding-agent');
      }

      // 2. Preparar historial y prompt
      let fullPrompt = '';
      if (systemPrompt) {
        fullPrompt += `[INSTRUCCIONES DEL SISTEMA]\n${systemPrompt}\n\n`;
      }

      for (const m of messages) {
        if (m.role === 'user') {
          fullPrompt += `Usuario: ${m.content}\n`;
        } else if (m.role === 'assistant') {
          fullPrompt += `Asistente: ${m.content}\n`;
        }
      }

      // Si el último mensaje es del usuario, ese es el trigger principal
      const lastMsg = messages[messages.length - 1];
      const sendText = fullPrompt.trim() || (lastMsg ? lastMsg.content : 'Hola');

      // 3. Suscribirse a los eventos de texto del asistente
      let assistantText = '';
      let runError: string | null = null;

      const unsubscribe = typeof session.subscribe === 'function' ? session.subscribe((ev: any) => {
        if (ev?.type === 'message_update' && ev.assistantMessageEvent) {
          const ame = ev.assistantMessageEvent;
          if (ame.type === 'text_delta' && ame.delta) {
            assistantText += ame.delta;
          }
          if (ame.error) {
            runError = String(ame.error?.message || ame.error);
          }
        }
        if (ev?.type === 'text_delta' && ev.delta) {
          assistantText += ev.delta;
        }
      }) : null;

      try {
        await session.prompt(sendText);
      } finally {
        if (typeof unsubscribe === 'function') {
          try { unsubscribe(); } catch {}
        }
      }

      if (runError) {
        throw new Error(runError);
      }

      return assistantText.trim() || 'No se recibió respuesta del modelo.';
    } catch (err: any) {
      throw new BadRequestException(
        `Error al invocar el modelo del Wizard (${modelKey}): ${err?.message || err}`
      );
    }
  }
}
