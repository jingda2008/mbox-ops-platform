export type SponsorTender={
  id:string
  points:number
  reviewed:readonly {productId:string;quantity:number;name:string;unitPriceMinor:number;specification:string}[]
  repeatOf?:string
}
