const {ensureWechatIdentity}=require('../../utils/auth')
const {request}=require('../../utils/request')
const outcome={
  accepted:'微信已受理。请在服务通知中核对余额，实际收到后再确认。',
  rejected:'微信拒绝了请求。请核查后台记录，本次不会重发。',
  unknown:'发送结果待核实。请查看微信服务通知，本次不会重发。',
}
Page({
  data:{code:'',busy:false,done:false,status:''},
  onLoad(){wx.hideShareMenu()},
  onInput(event){
    if(this.data.busy||this.data.done)return
    this.setData({code:event.detail.value.trim().toLowerCase(),status:''})
  },
  async confirm(){
    if(this.data.busy||this.data.done)return
    const pairCode=this.data.code
    if(!/^[0-9a-f]{16}$/.test(pairCode)){
      this.setData({status:'请粘贴服务号页面的 16 位配对码。'})
      return
    }
    this.setData({busy:true,status:'正在核对身份和微信授权…'})
    let submitted=false
    try{
      const token=await ensureWechatIdentity(true)
      if(!token)throw new Error('请先在正式小程序登录本人会员，再打开预览。')
      submitted=true
      const result=await request('/api/wechat/service-account/subscribe/confirm-owner',{
        method:'POST',requireTableSession:false,credentialDomain:'none',
        headers:{'x-mbox-wechat-identity':token},data:{pairCode,confirm:true},
      })
      this.setData({done:true,code:'',status:outcome[result.status]||outcome.unknown})
    }catch(error){
      if(submitted&&![400,401,409].includes(error.statusCode)){
        this.setData({done:true,code:'',status:outcome.unknown})
      }else{
        this.setData({status:error.message||'身份核对失败，请重新登录。'})
      }
    }finally{this.setData({busy:false})}
  },
})
