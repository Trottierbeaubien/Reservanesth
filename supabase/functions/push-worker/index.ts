// Supabase Edge Function (Deno). Deploy with verify_jwt=false, because cron uses a separate secret.
// This handler validates either the encrypted Vault cron secret or a real active user.
import { createClient } from 'npm:@supabase/supabase-js@2.80.0';
import webpush from 'npm:web-push@3.6.7';
const env=(key:string)=>{const v=Deno.env.get(key);if(!v)throw Error('Missing configuration: '+key);return v};
const permittedEndpoint=(endpoint:string)=>{try{const u=new URL(endpoint);return u.protocol==='https:'&&(!u.port||u.port==='443')&&!u.username&&!u.password&&(u.hostname==='fcm.googleapis.com'||u.hostname==='updates.push.services.mozilla.com'||u.hostname.endsWith('.push.apple.com')||u.hostname.endsWith('.notify.windows.com'))}catch{return false}};
const messages:Record<string,string>={available:'De nouvelles disponibilités sont publiées.',opened:'Des disponibilités sont ouvertes aux membres et aux externes ATE.',relaunch:'Des priorités opératoires sont encore disponibles. Consultez RéservAnesth pour réserver.',confirmation:'Votre réservation est confirmée. Consultez votre espace.',admin_registration:'Une nouvelle demande d’inscription attend votre approbation.',admin_booking:'Une réservation a été enregistrée. Consultez l’administration.',reminder:'Rappel : vous avez une réservation à venir. Consultez votre espace.'};
Deno.serve(async req=>{
 const origin='https://trottierbeaubien.github.io';
 const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin'};
 const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:cors});
 if(req.method==='OPTIONS')return new Response(null,{headers:cors});
 if(req.method!=='POST')return reply({error:'Method not allowed'},405);
 try{
 const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false}});
 const {data:config,error:configError}=await db.rpc('ra_worker_config');if(configError||!config?.cron_secret)throw Error('Configuration unavailable');
 const auth=req.headers.get('authorization')||'';
 if(auth!==`Bearer ${config.cron_secret}`){
 const token=auth.replace(/^Bearer /,'');const {data,error}=await db.auth.getUser(token);
 if(error||!data.user)return reply({error:'Unauthorized'},401);
 const userDb=createClient(env('SUPABASE_URL'),env('SUPABASE_ANON_KEY'),{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const s=await userDb.rpc('ra_snapshot');if(s.error||s.data?.profile?.state!=='active')return reply({error:'Forbidden'},403);
 }
 if(!config.vapid){const keys=webpush.generateVAPIDKeys();const saved=await db.rpc('ra_save_vapid',{public_key:keys.publicKey,private_key:keys.privateKey});if(saved.error)throw saved.error;const fresh=await db.rpc('ra_worker_config');if(fresh.error)throw fresh.error;config.vapid=fresh.data.vapid;}
 webpush.setVapidDetails(config.subject,config.vapid.publicKey,config.vapid.privateKey);
 let sent=0,failed=0,noDevice=0,processed=0;const started=Date.now();
 for(let pass=0;pass<10&&Date.now()-started<40000;pass++){
 const {data:jobs,error}=await db.rpc('ra_claim_jobs');if(error)throw error;if(!jobs.length)break;processed+=jobs.length;
 // Small bounded concurrent batch. A cron invocation drains remaining recipients.
 for(let start=0;start<jobs.length;start+=5){await Promise.all(jobs.slice(start,start+5).map(async(job:any)=>{
 let ok=true,reason='',accepted=0;const subs=job.subscriptions||[];if(!subs.length){ok=false;reason='Aucun appareil abonné';noDevice++}
 await Promise.all(subs.map(async(sub:any)=>{if(!permittedEndpoint(sub.endpoint)){ok=false;reason='Endpoint push non autorisé';return}
 try{await webpush.sendNotification({endpoint:sub.endpoint,keys:sub.keys},JSON.stringify({body:messages[job.kind]||'Une mise à jour vous attend.',tag:job.id,kind:job.kind}),{TTL:3600,timeout:8000});accepted++}
 catch(e:any){if(e.statusCode===404||e.statusCode===410){await db.rpc('ra_drop_subscription',{subscription_id:sub.id})}else{ok=false;reason='Échec transport '+String(e.statusCode||'réseau')}}
 }));
 if(subs.length&&!accepted){ok=false;reason=reason||'Aucun appareil destinataire valide'}
 const done=await db.rpc('ra_finish_job',{job_id:job.id,success:ok,message:reason||null});if(done.error)throw done.error;ok?sent++:failed++;
 }))}
 }
 return reply({processed,sent,failed,noDevice});
 }catch{return reply({error:'Traitement impossible. Vérifiez les journaux serveur et la configuration.'},500)}
});
