import { useEffect, useState } from "react";
import type { NormalizedApiClient } from "../normalized-api";
import { useConfirmationDialog } from "./ConfirmationDialog";

type Project = {id:string; name:string; active:boolean};
type RecentEntry = {id:string; name:string; date:string; amount:string; note:string};
type FinanceData = {projects:Project[]; recent:RecentEntry[]};

export function ManualFinanceForm({api, kind, today, busy, save}: {
  api: NormalizedApiClient; kind:"cost"|"income"; today:string; busy:boolean;
  save:(body:Record<string,unknown>, success:string)=>Promise<boolean>;
}) {
  const label = kind === "cost" ? "成本" : "收入";
  const {confirmAction} = useConfirmationDialog();
  const [data,setData] = useState<FinanceData|null>(null);
  const [revision,refresh] = useState(0);
  const [error,setError] = useState("");
  const [name,setName] = useState("");
  const [newProjectName,setNewProjectName] = useState("");
  const [selection,select] = useState("");
  const [day,setDay] = useState(today);
  const [direction,setDirection] = useState("increase");
  const [amount,setAmount] = useState("");
  const [note,setNote] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    api.getEndpoint<{data:FinanceData}>("/api/commercial-ops/manual-finance?kind="+kind)
      .then(response => {if(live) setData(response.data);})
      .catch(() => {if(live) setError("项目读取失败");});
    return () => {live=false;};
  },[api,kind,revision]);
  const projects = data?.projects.filter(p=>p.active) ?? [];
  const project = projects.find(p=>p.name===newProjectName) ?? projects.find(p=>p.id===selection) ?? projects[0];
  async function write(body:Record<string,unknown>, message:string) {
    if (!await save({...body,kind},message)) return false;
    refresh(r=>r+1);
    return true;
  }
  if (error) return <p role="alert">{error} <button onClick={()=>refresh(r=>r+1)}>重新读取</button></p>;
  if (!data) return <p role="status">正在读取{label}项目…</p>;
  return <section aria-label={label+"补录"}>
    <h3>{label}补录</h3>
    <p>{kind==="income"?"补录系统外收入，计入经营收入与利润。已有订单请在原订单收款。":"补录尚未进账的费用。工资、进货或其他位置已记的费用无需再填。"}</p>
    <fieldset disabled={busy}>
      <form className="owner-finance-form" onSubmit={async event=>{
        event.preventDefault();
        if(await write({action:"add",name:name.trim()},"项目已启用")) {setNewProjectName(name.trim()); setName("");}
      }}>
        <label>新项目名称<input value={name} required maxLength={64} onChange={e=>setName(e.target.value)}/></label>
        <button disabled={!name.trim()}>添加项目</button>
      </form>
      {project && <form className="owner-finance-form" onSubmit={async event=>{
        event.preventDefault();
        const cents=Math.round(Number(amount)*100);
        if(await write({action:"record",projectId:project.id,day,amount:direction==="increase"?cents:-cents,note:note.trim()},"已计入经营报表")) {
          setAmount(""); setNote("");
        }
      }}>
        <label>{label}项目<select value={project.id} onChange={e=>{setNewProjectName(""); select(e.target.value);}}>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <button type="button" onClick={async()=>{
          if(await confirmAction({title:"停用"+project.name,description:"历史记录仍可查询，同名项目可重新启用。",confirmLabel:"停用项目"}))
            await write({action:"disable",projectId:project.id},"项目已停用");
        }}>停用所选项目</button>
        <label>营业日<input type="date" required value={day} onChange={e=>setDay(e.target.value)}/></label>
        <label>增减<select value={direction} onChange={e=>setDirection(e.target.value)}><option value="increase">增加{label}</option><option value="decrease">减少{label}</option></select></label>
        <label>金额（元）<input type="number" required min="0.01" max="9999999.99" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
        <label>事由<input required maxLength={200} value={note} onChange={e=>setNote(e.target.value)}/></label>
        <button disabled={!note.trim()}>保存{label}</button>
      </form>}
    </fieldset>
    <h4>最近{label}记录</h4>
    {data.recent.length===0?<p>暂无补录</p>:<ul>{data.recent.map(e=><li key={e.id}>{e.date} · {e.name} · {Number(e.amount)>0?"+":""}{(Number(e.amount)/100).toFixed(2)} 元 · {e.note}</li>)}</ul>}
  </section>;
}
