import { getSetting, putSetting } from './storage.mjs';
import { localZone, verifyZone } from './time.mjs';

const defaults = () => ({ refresh:30, startup:true, zone:localZone(), weekStart:1, tokenUnit:'full', language:'zh-CN',
  appearance:'dark',accent:'orange',allowNetwork:true });
export function catalogSettings(db) { return { ...defaults(), ...getSetting(db,'preferences',{}) }; }
export function savePreferences(db, input) {
  const existing = catalogSettings(db);
  const result = { ...existing, ...input };
  if (![0,15,30,60,120,300].includes(result.refresh) || ![1,7].includes(result.weekStart) ||
      typeof result.startup !== 'boolean' || typeof result.allowNetwork !== 'boolean' || !['full','compact'].includes(result.tokenUnit) ||
      !['zh-CN','en-US'].includes(result.language) || !['dark','light','system'].includes(result.appearance) ||
      !['orange','violet','blue','teal','amber'].includes(result.accent)) throw new Error('invalid_preferences');
  const data = { refresh:result.refresh,startup:result.startup,allowNetwork:result.allowNetwork,zone:verifyZone(result.zone),
    weekStart:result.weekStart,tokenUnit:result.tokenUnit,language:result.language,appearance:result.appearance,accent:result.accent };
  putSetting(db,'preferences',data);
  return data;
}
