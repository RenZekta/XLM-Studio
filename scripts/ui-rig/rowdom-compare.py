import json,sys
b=json.load(open(sys.argv[1])); a=json.load(open(sys.argv[2]))
bad=0
for view in ('common','full'):
    B={r['arg']:r['dom'] for r in b[view]}; A={r['arg']:r['dom'] for r in a[view]}
    print(f"{view}: {len(B)} rows before, {len(A)} after; order same: {[r['arg'] for r in b[view]]==[r['arg'] for r in a[view]]}")
    for k in B:
        if k not in A: print('  missing after:',k); bad+=1
        elif A[k]!=B[k]:
            bad+=1; print('  DOM differs:',k); print('    before:',B[k][:260]); print('    after: ',A[k][:260])
    for k in A:
        if k not in B: print('  new after:',k); bad+=1
print('DIFFERENT ROWS:',bad)
