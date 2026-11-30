* initial states of the TSPC dynamic nodes (tb_div16 start-up check, design variable st = 0..7)
.param s1=((st+0)-8*floor((st+0)/8))
.param s2=((st+1)-8*floor((st+1)/8))
.param s3=((st+2)-8*floor((st+2)/8))
.param s4=((st+3)-8*floor((st+3)/8))
.ic v(xdiv.xs1.x)={vdd*floor(s1/4)} v(xdiv.xs1.y)={vdd*(floor(s1/2)-2*floor(s1/4))} v(xdiv.xs1.qb)={vdd*(s1-2*floor(s1/2))} v(xdiv.xs1.n1)={vdd} v(xdiv.xs1.n2)=0 v(xdiv.xs1.n3)=0 v(xdiv.xs2.x)={vdd*floor(s2/4)} v(xdiv.xs2.y)={vdd*(floor(s2/2)-2*floor(s2/4))} v(xdiv.xs2.qb)={vdd*(s2-2*floor(s2/2))} v(xdiv.xs2.n1)={vdd} v(xdiv.xs2.n2)=0 v(xdiv.xs2.n3)=0 v(xdiv.xs3.x)={vdd*floor(s3/4)} v(xdiv.xs3.y)={vdd*(floor(s3/2)-2*floor(s3/4))} v(xdiv.xs3.qb)={vdd*(s3-2*floor(s3/2))} v(xdiv.xs3.n1)={vdd} v(xdiv.xs3.n2)=0 v(xdiv.xs3.n3)=0 v(xdiv.xs4.x)={vdd*floor(s4/4)} v(xdiv.xs4.y)={vdd*(floor(s4/2)-2*floor(s4/4))} v(xdiv.xs4.qb)={vdd*(s4-2*floor(s4/2))} v(xdiv.xs4.n1)={vdd} v(xdiv.xs4.n2)=0 v(xdiv.xs4.n3)=0
