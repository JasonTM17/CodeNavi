/**
 * U17.B item 1 & 3: shared LCS helper (`apps/web/src/domain/lcs.mjs`) and its
 * two consumers (`components/diff-view.mjs` public sample diff and
 * `domain/ide-history.mjs` history diff).
 *
 * Self-contained: uses embedded HEAD-recorded golden fixtures (captured from
 * HEAD before refactoring) plus seeded differential fuzz invariants. Does NOT
 * read `.git`, git CLI or plan files, so it passes on a clean checkout/archive.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    computeLcsOps,
    LCS_MAX_CELLS,
    LCS_TOO_LARGE,
} from '../../apps/web/src/domain/lcs.mjs';
import {
    computeLineDiff,
    DIFF_LINE_CAP,
} from '../../apps/web/src/components/diff-view.mjs';
import {
    diffVersions,
    HISTORY_CODES,
    MAX_DIFF_LINES,
} from '../../apps/web/src/domain/ide-history.mjs';

const GOLDEN = {"DIFF_LINE_CAP":400,"MAX_DIFF_LINES":2000,"tieSample":["del","same","add"],"small":[["","",{"rows":[["s",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[],"removed":[],"hunks":[],"leftLines":1,"rightLines":1,"editedLines":[0,0],"identical":true}],["","x",{"rows":[["d",""],["a","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,"x"]],"removed":[[1,""]],"hunks":[[1,1,1,1,[["d","",1,null],["a","x",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["x","",{"rows":[["d","x"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,""]],"removed":[[1,"x"]],"hunks":[[1,1,1,1,[["d","x",1,null],["a","",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["a","a",{"rows":[["s","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[],"removed":[],"hunks":[],"leftLines":1,"rightLines":1,"editedLines":[0,0],"identical":true}],["a","b",{"rows":[["d","a"],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,"b"]],"removed":[[1,"a"]],"hunks":[[1,1,1,1,[["d","a",1,null],["a","b",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["a\n","a",{"rows":[["s","a"],["d",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":1},{"added":[],"removed":[[2,""]],"hunks":[[2,1,2,0,[["d","",2,null]]]],"leftLines":2,"rightLines":1,"editedLines":[1,0],"identical":false}],["a","a\n",{"rows":[["s","a"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":2},{"added":[[2,""]],"removed":[],"hunks":[[2,0,2,1,[["a","",null,2]]]],"leftLines":1,"rightLines":2,"editedLines":[0,1],"identical":false}],["a\nb\n","a\nb",{"rows":[["s","a"],["s","b"],["d",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":2},{"added":[],"removed":[[3,""]],"hunks":[[3,1,3,0,[["d","",3,null]]]],"leftLines":3,"rightLines":2,"editedLines":[1,0],"identical":false}],["a\r\nb\nc","a\nb\nc",{"rows":[["s","a"],["s","b"],["s","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":3},{"added":[],"removed":[],"hunks":[],"leftLines":3,"rightLines":3,"editedLines":[0,0],"identical":true}],["a\rb","a\nb",{"rows":[["d","a\rb"],["a","a"],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":2},{"added":[[1,"a"],[2,"b"]],"removed":[[1,"a\rb"]],"hunks":[[1,1,1,2,[["d","a\rb",1,null],["a","a",null,1],["a","b",null,2]]]],"leftLines":1,"rightLines":2,"editedLines":[1,2],"identical":false}],["a\r\nb","a\rc\r\nb",{"rows":[["d","a"],["a","a\rc"],["s","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":2},{"added":[[1,"a\rc"]],"removed":[[1,"a"]],"hunks":[[1,1,1,1,[["d","a",1,null],["a","a\rc",null,1]]]],"leftLines":2,"rightLines":2,"editedLines":[1,1],"identical":false}],["🚀\nế\n🧪","🧪\nế\n🚀",{"rows":[["d","🚀"],["d","ế"],["s","🧪"],["a","ế"],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":3},{"added":[[2,"ế"],[3,"🚀"]],"removed":[[1,"🚀"],[2,"ế"]],"hunks":[[1,2,1,0,[["d","🚀",1,null],["d","ế",2,null]]],[4,0,2,2,[["a","ế",null,2],["a","🚀",null,3]]]],"leftLines":3,"rightLines":3,"editedLines":[2,2],"identical":false}],["Tiếng Việt\nĐường dẫn 🧪\nXong","Tiếng Việt\nĐường dẫn 🚀\nXong",{"rows":[["s","Tiếng Việt"],["d","Đường dẫn 🧪"],["a","Đường dẫn 🚀"],["s","Xong"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":3},{"added":[[2,"Đường dẫn 🚀"]],"removed":[[2,"Đường dẫn 🧪"]],"hunks":[[2,1,2,1,[["d","Đường dẫn 🧪",2,null],["a","Đường dẫn 🚀",null,2]]]],"leftLines":3,"rightLines":3,"editedLines":[1,1],"identical":false}],["a\na\na","a\na",{"rows":[["s","a"],["s","a"],["d","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":2},{"added":[],"removed":[[3,"a"]],"hunks":[[3,1,3,0,[["d","a",3,null]]]],"leftLines":3,"rightLines":2,"editedLines":[1,0],"identical":false}],["a\na","a\na\na",{"rows":[["s","a"],["s","a"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":3},{"added":[[3,"a"]],"removed":[],"hunks":[[3,0,3,1,[["a","a",null,3]]]],"leftLines":2,"rightLines":3,"editedLines":[0,1],"identical":false}],["a\na\nb","a\nb\na",{"rows":[["s","a"],["d","a"],["s","b"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":3},{"added":[[3,"a"]],"removed":[[2,"a"]],"hunks":[[2,1,2,0,[["d","a",2,null]]],[4,0,3,1,[["a","a",null,3]]]],"leftLines":3,"rightLines":3,"editedLines":[1,1],"identical":false}],["b\na","a\nb",{"rows":[["d","b"],["s","a"],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":2},{"added":[[2,"b"]],"removed":[[1,"b"]],"hunks":[[1,1,1,0,[["d","b",1,null]]],[3,0,2,1,[["a","b",null,2]]]],"leftLines":2,"rightLines":2,"editedLines":[1,1],"identical":false}],["x\ny\nz","a\nb\nc",{"rows":[["d","x"],["d","y"],["d","z"],["a","a"],["a","b"],["a","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":3},{"added":[[1,"a"],[2,"b"],[3,"c"]],"removed":[[1,"x"],[2,"y"],[3,"z"]],"hunks":[[1,3,1,3,[["d","x",1,null],["d","y",2,null],["d","z",3,null],["a","a",null,1],["a","b",null,2],["a","c",null,3]]]],"leftLines":3,"rightLines":3,"editedLines":[3,3],"identical":false}],["1\n2\n3\n4\n5","1\n3\n5",{"rows":[["s","1"],["d","2"],["s","3"],["d","4"],["s","5"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":5,"actualCount":3},{"added":[],"removed":[[2,"2"],[4,"4"]],"hunks":[[2,1,2,0,[["d","2",2,null]]],[4,1,3,0,[["d","4",4,null]]]],"leftLines":5,"rightLines":3,"editedLines":[2,0],"identical":false}],["1\n3\n5","1\n2\n3\n4\n5",{"rows":[["s","1"],["a","2"],["s","3"],["a","4"],["s","5"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":5},{"added":[[2,"2"],[4,"4"]],"removed":[],"hunks":[[2,0,2,1,[["a","2",null,2]]],[3,0,4,1,[["a","4",null,4]]]],"leftLines":3,"rightLines":5,"editedLines":[0,2],"identical":false}],["  space  \ntab\tline","\tspace\ntab\tline  ",{"rows":[["d","  space  "],["d","tab\tline"],["a","\tspace"],["a","tab\tline  "]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":2},{"added":[[1,"\tspace"],[2,"tab\tline  "]],"removed":[[1,"  space  "],[2,"tab\tline"]],"hunks":[[1,2,1,2,[["d","  space  ",1,null],["d","tab\tline",2,null],["a","\tspace",null,1],["a","tab\tline  ",null,2]]]],"leftLines":2,"rightLines":2,"editedLines":[2,2],"identical":false}],["null","",{"rows":[["d","null"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,""]],"removed":[[1,"null"]],"hunks":[[1,1,1,1,[["d","null",1,null],["a","",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["kết quả 1\nkết quả 2","kết quả 2",{"rows":[["d","kết quả 1"],["s","kết quả 2"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":1},{"added":[],"removed":[[1,"kết quả 1"]],"hunks":[[1,1,1,0,[["d","kết quả 1",1,null]]]],"leftLines":2,"rightLines":1,"editedLines":[1,0],"identical":false}],["line\r\n\r\nline","line\n\nline",{"rows":[["s","line"],["s",""],["s","line"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":3},{"added":[],"removed":[],"hunks":[],"leftLines":3,"rightLines":3,"editedLines":[0,0],"identical":true}],["🚀","🚀",{"rows":[["s","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[],"removed":[],"hunks":[],"leftLines":1,"rightLines":1,"editedLines":[0,0],"identical":true}],["ế","ệ",{"rows":[["d","ế"],["a","ệ"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,"ệ"]],"removed":[[1,"ế"]],"hunks":[[1,1,1,1,[["d","ế",1,null],["a","ệ",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["\nc\n","c\nc\n\nc\na\nc\nb\nc\nc\nx\nb\n🚀",{"rows":[["d",""],["s","c"],["a","c"],["s",""],["a","c"],["a","a"],["a","c"],["a","b"],["a","c"],["a","c"],["a","x"],["a","b"],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":12},{"added":[[2,"c"],[4,"c"],[5,"a"],[6,"c"],[7,"b"],[8,"c"],[9,"c"],[10,"x"],[11,"b"],[12,"🚀"]],"removed":[[1,""]],"hunks":[[1,1,1,0,[["d","",1,null]]],[3,0,2,1,[["a","c",null,2]]],[4,0,4,9,[["a","c",null,4],["a","a",null,5],["a","c",null,6],["a","b",null,7],["a","c",null,8],["a","c",null,9],["a","x",null,10],["a","b",null,11],["a","🚀",null,12]]]],"leftLines":3,"rightLines":12,"editedLines":[1,10],"identical":false}],["ế\n\n\n\nx\nx\nc\nc\n🚀\nc\na\nb\nc","x\n\n\n🚀\na\n🚀\na",{"rows":[["d","ế"],["d",""],["a","x"],["s",""],["s",""],["d","x"],["d","x"],["d","c"],["d","c"],["s","🚀"],["d","c"],["s","a"],["d","b"],["d","c"],["a","🚀"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":13,"actualCount":7},{"added":[[1,"x"],[6,"🚀"],[7,"a"]],"removed":[[1,"ế"],[2,""],[5,"x"],[6,"x"],[7,"c"],[8,"c"],[10,"c"],[12,"b"],[13,"c"]],"hunks":[[1,2,1,1,[["d","ế",1,null],["d","",2,null],["a","x",null,1]]],[5,4,4,0,[["d","x",5,null],["d","x",6,null],["d","c",7,null],["d","c",8,null]]],[10,1,5,0,[["d","c",10,null]]],[12,2,6,2,[["d","b",12,null],["d","c",13,null],["a","🚀",null,6],["a","a",null,7]]]],"leftLines":13,"rightLines":7,"editedLines":[9,3],"identical":false}],["c\n\n🚀\na\nb\nế\nb\nx\nế\nc","c\nx\nb\n\n🚀\nx\nx\na\n\nc",{"rows":[["s","c"],["a","x"],["a","b"],["s",""],["s","🚀"],["d","a"],["d","b"],["d","ế"],["d","b"],["s","x"],["d","ế"],["a","x"],["a","a"],["a",""],["s","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":10,"actualCount":10},{"added":[[2,"x"],[3,"b"],[7,"x"],[8,"a"],[9,""]],"removed":[[4,"a"],[5,"b"],[6,"ế"],[7,"b"],[9,"ế"]],"hunks":[[2,0,2,2,[["a","x",null,2],["a","b",null,3]]],[4,4,6,0,[["d","a",4,null],["d","b",5,null],["d","ế",6,null],["d","b",7,null]]],[9,1,7,3,[["d","ế",9,null],["a","x",null,7],["a","a",null,8],["a","",null,9]]]],"leftLines":10,"rightLines":10,"editedLines":[5,5],"identical":false}],["b\nb\n🚀\n\na","b\na",{"rows":[["s","b"],["d","b"],["d","🚀"],["d",""],["s","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":5,"actualCount":2},{"added":[],"removed":[[2,"b"],[3,"🚀"],[4,""]],"hunks":[[2,3,2,0,[["d","b",2,null],["d","🚀",3,null],["d","",4,null]]]],"leftLines":5,"rightLines":2,"editedLines":[3,0],"identical":false}],["a\nx\nx\n🚀\nế\nb\n\na\nx\nx\n\nế\n","",{"rows":[["d","a"],["d","x"],["d","x"],["d","🚀"],["d","ế"],["d","b"],["s",""],["d","a"],["d","x"],["d","x"],["d",""],["d","ế"],["d",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":13,"actualCount":1},{"added":[],"removed":[[1,"a"],[2,"x"],[3,"x"],[4,"🚀"],[5,"ế"],[6,"b"],[8,"a"],[9,"x"],[10,"x"],[11,""],[12,"ế"],[13,""]],"hunks":[[1,6,1,0,[["d","a",1,null],["d","x",2,null],["d","x",3,null],["d","🚀",4,null],["d","ế",5,null],["d","b",6,null]]],[8,6,2,0,[["d","a",8,null],["d","x",9,null],["d","x",10,null],["d","",11,null],["d","ế",12,null],["d","",13,null]]]],"leftLines":13,"rightLines":1,"editedLines":[12,0],"identical":false}],["c","c\nc\nb\nế",{"rows":[["s","c"],["a","c"],["a","b"],["a","ế"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":4},{"added":[[2,"c"],[3,"b"],[4,"ế"]],"removed":[],"hunks":[[2,0,2,3,[["a","c",null,2],["a","b",null,3],["a","ế",null,4]]]],"leftLines":1,"rightLines":4,"editedLines":[0,3],"identical":false}],["x\n🚀\nb\nb\na\na\nc\nx","ế\na\n🚀\nx\n\n🚀\nc\na",{"rows":[["a","ế"],["a","a"],["a","🚀"],["s","x"],["a",""],["s","🚀"],["d","b"],["d","b"],["d","a"],["d","a"],["s","c"],["d","x"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":8,"actualCount":8},{"added":[[1,"ế"],[2,"a"],[3,"🚀"],[5,""],[8,"a"]],"removed":[[3,"b"],[4,"b"],[5,"a"],[6,"a"],[8,"x"]],"hunks":[[1,0,1,3,[["a","ế",null,1],["a","a",null,2],["a","🚀",null,3]]],[2,0,5,1,[["a","",null,5]]],[3,4,7,0,[["d","b",3,null],["d","b",4,null],["d","a",5,null],["d","a",6,null]]],[8,1,8,1,[["d","x",8,null],["a","a",null,8]]]],"leftLines":8,"rightLines":8,"editedLines":[5,5],"identical":false}],["\n🚀\n🚀\na\na\nx","x\nc\nc\na\n🚀\nx\nc\nc\n\n🚀",{"rows":[["d",""],["d","🚀"],["d","🚀"],["d","a"],["a","x"],["a","c"],["a","c"],["s","a"],["a","🚀"],["s","x"],["a","c"],["a","c"],["a",""],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":6,"actualCount":10},{"added":[[1,"x"],[2,"c"],[3,"c"],[5,"🚀"],[7,"c"],[8,"c"],[9,""],[10,"🚀"]],"removed":[[1,""],[2,"🚀"],[3,"🚀"],[4,"a"]],"hunks":[[1,4,1,3,[["d","",1,null],["d","🚀",2,null],["d","🚀",3,null],["d","a",4,null],["a","x",null,1],["a","c",null,2],["a","c",null,3]]],[6,0,5,1,[["a","🚀",null,5]]],[7,0,7,4,[["a","c",null,7],["a","c",null,8],["a","",null,9],["a","🚀",null,10]]]],"leftLines":6,"rightLines":10,"editedLines":[4,8],"identical":false}],["a\nx\nc\n🚀\nb\na","",{"rows":[["d","a"],["d","x"],["d","c"],["d","🚀"],["d","b"],["d","a"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":6,"actualCount":1},{"added":[[1,""]],"removed":[[1,"a"],[2,"x"],[3,"c"],[4,"🚀"],[5,"b"],[6,"a"]],"hunks":[[1,6,1,1,[["d","a",1,null],["d","x",2,null],["d","c",3,null],["d","🚀",4,null],["d","b",5,null],["d","a",6,null],["a","",null,1]]]],"leftLines":6,"rightLines":1,"editedLines":[6,1],"identical":false}],["ế","x\nc\nb",{"rows":[["d","ế"],["a","x"],["a","c"],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":3},{"added":[[1,"x"],[2,"c"],[3,"b"]],"removed":[[1,"ế"]],"hunks":[[1,1,1,3,[["d","ế",1,null],["a","x",null,1],["a","c",null,2],["a","b",null,3]]]],"leftLines":1,"rightLines":3,"editedLines":[1,3],"identical":false}],["🚀\nc\nc\na","b\nc\n🚀\nb\n\nx\nx\n🚀",{"rows":[["d","🚀"],["d","c"],["a","b"],["s","c"],["d","a"],["a","🚀"],["a","b"],["a",""],["a","x"],["a","x"],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":4,"actualCount":8},{"added":[[1,"b"],[3,"🚀"],[4,"b"],[5,""],[6,"x"],[7,"x"],[8,"🚀"]],"removed":[[1,"🚀"],[2,"c"],[4,"a"]],"hunks":[[1,2,1,1,[["d","🚀",1,null],["d","c",2,null],["a","b",null,1]]],[4,1,3,6,[["d","a",4,null],["a","🚀",null,3],["a","b",null,4],["a","",null,5],["a","x",null,6],["a","x",null,7],["a","🚀",null,8]]]],"leftLines":4,"rightLines":8,"editedLines":[3,7],"identical":false}],["a\nx\nế\n🚀\n🚀\nế\nx\nx","c\n🚀\na",{"rows":[["d","a"],["d","x"],["d","ế"],["d","🚀"],["a","c"],["s","🚀"],["d","ế"],["d","x"],["d","x"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":8,"actualCount":3},{"added":[[1,"c"],[3,"a"]],"removed":[[1,"a"],[2,"x"],[3,"ế"],[4,"🚀"],[6,"ế"],[7,"x"],[8,"x"]],"hunks":[[1,4,1,1,[["d","a",1,null],["d","x",2,null],["d","ế",3,null],["d","🚀",4,null],["a","c",null,1]]],[6,3,3,1,[["d","ế",6,null],["d","x",7,null],["d","x",8,null],["a","a",null,3]]]],"leftLines":8,"rightLines":3,"editedLines":[7,2],"identical":false}],["c\nx\n\na\n🚀\nb\nế\nế\nx\nế\nc","a",{"rows":[["d","c"],["d","x"],["d",""],["s","a"],["d","🚀"],["d","b"],["d","ế"],["d","ế"],["d","x"],["d","ế"],["d","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":11,"actualCount":1},{"added":[],"removed":[[1,"c"],[2,"x"],[3,""],[5,"🚀"],[6,"b"],[7,"ế"],[8,"ế"],[9,"x"],[10,"ế"],[11,"c"]],"hunks":[[1,3,1,0,[["d","c",1,null],["d","x",2,null],["d","",3,null]]],[5,7,2,0,[["d","🚀",5,null],["d","b",6,null],["d","ế",7,null],["d","ế",8,null],["d","x",9,null],["d","ế",10,null],["d","c",11,null]]]],"leftLines":11,"rightLines":1,"editedLines":[10,0],"identical":false}],["b","a\nb\n🚀\na\n🚀\n🚀\nx\na\nb\na\nb\n\n",{"rows":[["a","a"],["s","b"],["a","🚀"],["a","a"],["a","🚀"],["a","🚀"],["a","x"],["a","a"],["a","b"],["a","a"],["a","b"],["a",""],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":13},{"added":[[1,"a"],[3,"🚀"],[4,"a"],[5,"🚀"],[6,"🚀"],[7,"x"],[8,"a"],[9,"b"],[10,"a"],[11,"b"],[12,""],[13,""]],"removed":[],"hunks":[[1,0,1,1,[["a","a",null,1]]],[2,0,3,11,[["a","🚀",null,3],["a","a",null,4],["a","🚀",null,5],["a","🚀",null,6],["a","x",null,7],["a","a",null,8],["a","b",null,9],["a","a",null,10],["a","b",null,11],["a","",null,12],["a","",null,13]]]],"leftLines":1,"rightLines":13,"editedLines":[0,12],"identical":false}],["ế","b\n\n🚀\n",{"rows":[["d","ế"],["a","b"],["a",""],["a","🚀"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":4},{"added":[[1,"b"],[2,""],[3,"🚀"],[4,""]],"removed":[[1,"ế"]],"hunks":[[1,1,1,4,[["d","ế",1,null],["a","b",null,1],["a","",null,2],["a","🚀",null,3],["a","",null,4]]]],"leftLines":1,"rightLines":4,"editedLines":[1,4],"identical":false}],["ế\na\n🚀\n\n🚀\na\nc","\nb",{"rows":[["d","ế"],["d","a"],["d","🚀"],["s",""],["d","🚀"],["d","a"],["d","c"],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":7,"actualCount":2},{"added":[[2,"b"]],"removed":[[1,"ế"],[2,"a"],[3,"🚀"],[5,"🚀"],[6,"a"],[7,"c"]],"hunks":[[1,3,1,0,[["d","ế",1,null],["d","a",2,null],["d","🚀",3,null]]],[5,3,2,1,[["d","🚀",5,null],["d","a",6,null],["d","c",7,null],["a","b",null,2]]]],"leftLines":7,"rightLines":2,"editedLines":[6,1],"identical":false}],["b\nc\nc\n🚀","c\nc\n\nc\nb\nx\na\na",{"rows":[["d","b"],["s","c"],["s","c"],["d","🚀"],["a",""],["a","c"],["a","b"],["a","x"],["a","a"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":4,"actualCount":8},{"added":[[3,""],[4,"c"],[5,"b"],[6,"x"],[7,"a"],[8,"a"]],"removed":[[1,"b"],[4,"🚀"]],"hunks":[[1,1,1,0,[["d","b",1,null]]],[4,1,3,6,[["d","🚀",4,null],["a","",null,3],["a","c",null,4],["a","b",null,5],["a","x",null,6],["a","a",null,7],["a","a",null,8]]]],"leftLines":4,"rightLines":8,"editedLines":[2,6],"identical":false}],["a\nb\n\nb\na\nc\na\n\na\n\na\nx","a\n🚀\nx\nb\nc\na\nb\nế\na\n",{"rows":[["s","a"],["d","b"],["d",""],["a","🚀"],["a","x"],["s","b"],["d","a"],["s","c"],["s","a"],["d",""],["a","b"],["a","ế"],["s","a"],["s",""],["d","a"],["d","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":12,"actualCount":10},{"added":[[2,"🚀"],[3,"x"],[7,"b"],[8,"ế"]],"removed":[[2,"b"],[3,""],[5,"a"],[8,""],[11,"a"],[12,"x"]],"hunks":[[2,2,2,2,[["d","b",2,null],["d","",3,null],["a","🚀",null,2],["a","x",null,3]]],[5,1,5,0,[["d","a",5,null]]],[8,1,7,2,[["d","",8,null],["a","b",null,7],["a","ế",null,8]]],[11,2,11,0,[["d","a",11,null],["d","x",12,null]]]],"leftLines":12,"rightLines":10,"editedLines":[6,4],"identical":false}],["a","a\n\nế",{"rows":[["s","a"],["a",""],["a","ế"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":3},{"added":[[2,""],[3,"ế"]],"removed":[],"hunks":[[2,0,2,2,[["a","",null,2],["a","ế",null,3]]]],"leftLines":1,"rightLines":3,"editedLines":[0,2],"identical":false}],["a\nx\n\nb\n\nb\nx\nế\n\nb\nb\na","ế\nb\n\nc\nc\na\n\nx\nx",{"rows":[["d","a"],["d","x"],["d",""],["d","b"],["d",""],["d","b"],["d","x"],["s","ế"],["d",""],["s","b"],["d","b"],["a",""],["a","c"],["a","c"],["s","a"],["a",""],["a","x"],["a","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":12,"actualCount":9},{"added":[[3,""],[4,"c"],[5,"c"],[7,""],[8,"x"],[9,"x"]],"removed":[[1,"a"],[2,"x"],[3,""],[4,"b"],[5,""],[6,"b"],[7,"x"],[9,""],[11,"b"]],"hunks":[[1,7,1,0,[["d","a",1,null],["d","x",2,null],["d","",3,null],["d","b",4,null],["d","",5,null],["d","b",6,null],["d","x",7,null]]],[9,1,2,0,[["d","",9,null]]],[11,1,3,3,[["d","b",11,null],["a","",null,3],["a","c",null,4],["a","c",null,5]]],[13,0,7,3,[["a","",null,7],["a","x",null,8],["a","x",null,9]]]],"leftLines":12,"rightLines":9,"editedLines":[9,6],"identical":false}],["c\nb","\nc\nc\nx\n🚀\nế\na\na",{"rows":[["a",""],["s","c"],["d","b"],["a","c"],["a","x"],["a","🚀"],["a","ế"],["a","a"],["a","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":8},{"added":[[1,""],[3,"c"],[4,"x"],[5,"🚀"],[6,"ế"],[7,"a"],[8,"a"]],"removed":[[2,"b"]],"hunks":[[1,0,1,1,[["a","",null,1]]],[2,1,3,6,[["d","b",2,null],["a","c",null,3],["a","x",null,4],["a","🚀",null,5],["a","ế",null,6],["a","a",null,7],["a","a",null,8]]]],"leftLines":2,"rightLines":8,"editedLines":[1,7],"identical":false}],["a\nc\nc\nc\nế\na\nế","\nc\na\n🚀\n🚀\nb\nc\na",{"rows":[["d","a"],["d","c"],["a",""],["s","c"],["a","a"],["a","🚀"],["a","🚀"],["a","b"],["s","c"],["d","ế"],["s","a"],["d","ế"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":7,"actualCount":8},{"added":[[1,""],[3,"a"],[4,"🚀"],[5,"🚀"],[6,"b"]],"removed":[[1,"a"],[2,"c"],[5,"ế"],[7,"ế"]],"hunks":[[1,2,1,1,[["d","a",1,null],["d","c",2,null],["a","",null,1]]],[4,0,3,4,[["a","a",null,3],["a","🚀",null,4],["a","🚀",null,5],["a","b",null,6]]],[5,1,8,0,[["d","ế",5,null]]],[7,1,9,0,[["d","ế",7,null]]]],"leftLines":7,"rightLines":8,"editedLines":[4,5],"identical":false}],["🚀\nx\na\nb\n🚀\nx\nx\n🚀\nx\n🚀\nc","\na\nc\nế\nx\na\n\n\n🚀\nb\nế\n🚀",{"rows":[["d","🚀"],["d","x"],["a",""],["s","a"],["d","b"],["d","🚀"],["d","x"],["a","c"],["a","ế"],["s","x"],["a","a"],["a",""],["a",""],["s","🚀"],["d","x"],["a","b"],["a","ế"],["s","🚀"],["d","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":11,"actualCount":12},{"added":[[1,""],[3,"c"],[4,"ế"],[6,"a"],[7,""],[8,""],[10,"b"],[11,"ế"]],"removed":[[1,"🚀"],[2,"x"],[4,"b"],[5,"🚀"],[6,"x"],[9,"x"],[11,"c"]],"hunks":[[1,2,1,1,[["d","🚀",1,null],["d","x",2,null],["a","",null,1]]],[4,3,3,2,[["d","b",4,null],["d","🚀",5,null],["d","x",6,null],["a","c",null,3],["a","ế",null,4]]],[8,0,6,3,[["a","a",null,6],["a","",null,7],["a","",null,8]]],[9,1,10,2,[["d","x",9,null],["a","b",null,10],["a","ế",null,11]]],[11,1,13,0,[["d","c",11,null]]]],"leftLines":11,"rightLines":12,"editedLines":[7,8],"identical":false}],["","",{"rows":[["s",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[],"removed":[],"hunks":[],"leftLines":1,"rightLines":1,"editedLines":[0,0],"identical":true}],["","\nx\nb\nế\nb\n🚀\nc\nế\nb\nx",{"rows":[["s",""],["a","x"],["a","b"],["a","ế"],["a","b"],["a","🚀"],["a","c"],["a","ế"],["a","b"],["a","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":10},{"added":[[2,"x"],[3,"b"],[4,"ế"],[5,"b"],[6,"🚀"],[7,"c"],[8,"ế"],[9,"b"],[10,"x"]],"removed":[],"hunks":[[2,0,2,9,[["a","x",null,2],["a","b",null,3],["a","ế",null,4],["a","b",null,5],["a","🚀",null,6],["a","c",null,7],["a","ế",null,8],["a","b",null,9],["a","x",null,10]]]],"leftLines":1,"rightLines":10,"editedLines":[0,9],"identical":false}],["ế\n🚀\n🚀\nc\na\nx\nb\n🚀\na\n","a\nb\nế\nế\nc\nb\n\na\na\n\nc\na\n",{"rows":[["a","a"],["a","b"],["s","ế"],["d","🚀"],["d","🚀"],["a","ế"],["s","c"],["d","a"],["d","x"],["s","b"],["d","🚀"],["a",""],["s","a"],["a","a"],["s",""],["a","c"],["a","a"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":10,"actualCount":13},{"added":[[1,"a"],[2,"b"],[4,"ế"],[7,""],[9,"a"],[11,"c"],[12,"a"],[13,""]],"removed":[[2,"🚀"],[3,"🚀"],[5,"a"],[6,"x"],[8,"🚀"]],"hunks":[[1,0,1,2,[["a","a",null,1],["a","b",null,2]]],[2,2,4,1,[["d","🚀",2,null],["d","🚀",3,null],["a","ế",null,4]]],[5,2,6,0,[["d","a",5,null],["d","x",6,null]]],[8,1,7,1,[["d","🚀",8,null],["a","",null,7]]],[10,0,9,1,[["a","a",null,9]]],[11,0,11,3,[["a","c",null,11],["a","a",null,12],["a","",null,13]]]],"leftLines":10,"rightLines":13,"editedLines":[5,8],"identical":false}],["ế\nx","🚀\n\nế\na\nb\n\nb\na\nc\nc\nb\nế",{"rows":[["a","🚀"],["a",""],["s","ế"],["d","x"],["a","a"],["a","b"],["a",""],["a","b"],["a","a"],["a","c"],["a","c"],["a","b"],["a","ế"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":12},{"added":[[1,"🚀"],[2,""],[4,"a"],[5,"b"],[6,""],[7,"b"],[8,"a"],[9,"c"],[10,"c"],[11,"b"],[12,"ế"]],"removed":[[2,"x"]],"hunks":[[1,0,1,2,[["a","🚀",null,1],["a","",null,2]]],[2,1,4,9,[["d","x",2,null],["a","a",null,4],["a","b",null,5],["a","",null,6],["a","b",null,7],["a","a",null,8],["a","c",null,9],["a","c",null,10],["a","b",null,11],["a","ế",null,12]]]],"leftLines":2,"rightLines":12,"editedLines":[1,11],"identical":false}],["\nb","a\nb\n\n🚀\na\nb\nx\nc\n\n🚀",{"rows":[["a","a"],["a","b"],["s",""],["a","🚀"],["a","a"],["s","b"],["a","x"],["a","c"],["a",""],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":10},{"added":[[1,"a"],[2,"b"],[4,"🚀"],[5,"a"],[7,"x"],[8,"c"],[9,""],[10,"🚀"]],"removed":[],"hunks":[[1,0,1,2,[["a","a",null,1],["a","b",null,2]]],[2,0,4,2,[["a","🚀",null,4],["a","a",null,5]]],[3,0,7,4,[["a","x",null,7],["a","c",null,8],["a","",null,9],["a","🚀",null,10]]]],"leftLines":2,"rightLines":10,"editedLines":[0,8],"identical":false}],["🚀","a\nc\nế\n🚀\nc\nb\nb\n🚀",{"rows":[["a","a"],["a","c"],["a","ế"],["s","🚀"],["a","c"],["a","b"],["a","b"],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":8},{"added":[[1,"a"],[2,"c"],[3,"ế"],[5,"c"],[6,"b"],[7,"b"],[8,"🚀"]],"removed":[],"hunks":[[1,0,1,3,[["a","a",null,1],["a","c",null,2],["a","ế",null,3]]],[2,0,5,4,[["a","c",null,5],["a","b",null,6],["a","b",null,7],["a","🚀",null,8]]]],"leftLines":1,"rightLines":8,"editedLines":[0,7],"identical":false}],["","ế\nc\nế\nế\nế\nế\nế\nc\nc\na\na\n",{"rows":[["a","ế"],["a","c"],["a","ế"],["a","ế"],["a","ế"],["a","ế"],["a","ế"],["a","c"],["a","c"],["a","a"],["a","a"],["s",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":12},{"added":[[1,"ế"],[2,"c"],[3,"ế"],[4,"ế"],[5,"ế"],[6,"ế"],[7,"ế"],[8,"c"],[9,"c"],[10,"a"],[11,"a"]],"removed":[],"hunks":[[1,0,1,11,[["a","ế",null,1],["a","c",null,2],["a","ế",null,3],["a","ế",null,4],["a","ế",null,5],["a","ế",null,6],["a","ế",null,7],["a","c",null,8],["a","c",null,9],["a","a",null,10],["a","a",null,11]]]],"leftLines":1,"rightLines":12,"editedLines":[0,11],"identical":false}],["x\nc\nế\n\n🚀\nế","b\nb\nc\n\nb",{"rows":[["d","x"],["a","b"],["a","b"],["s","c"],["d","ế"],["s",""],["d","🚀"],["d","ế"],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":6,"actualCount":5},{"added":[[1,"b"],[2,"b"],[5,"b"]],"removed":[[1,"x"],[3,"ế"],[5,"🚀"],[6,"ế"]],"hunks":[[1,1,1,2,[["d","x",1,null],["a","b",null,1],["a","b",null,2]]],[3,1,4,0,[["d","ế",3,null]]],[5,2,5,1,[["d","🚀",5,null],["d","ế",6,null],["a","b",null,5]]]],"leftLines":6,"rightLines":5,"editedLines":[4,3],"identical":false}],["x\na\nx\nx\nc\n\nế\n\nb\nx\nx\nx\n🚀","🚀\nế\nế\nx\nx\n\nc\nc",{"rows":[["d","x"],["d","a"],["d","x"],["d","x"],["d","c"],["d",""],["a","🚀"],["s","ế"],["d",""],["d","b"],["d","x"],["a","ế"],["s","x"],["s","x"],["d","🚀"],["a",""],["a","c"],["a","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":13,"actualCount":8},{"added":[[1,"🚀"],[3,"ế"],[6,""],[7,"c"],[8,"c"]],"removed":[[1,"x"],[2,"a"],[3,"x"],[4,"x"],[5,"c"],[6,""],[8,""],[9,"b"],[10,"x"],[13,"🚀"]],"hunks":[[1,6,1,1,[["d","x",1,null],["d","a",2,null],["d","x",3,null],["d","x",4,null],["d","c",5,null],["d","",6,null],["a","🚀",null,1]]],[8,3,3,1,[["d","",8,null],["d","b",9,null],["d","x",10,null],["a","ế",null,3]]],[13,1,6,3,[["d","🚀",13,null],["a","",null,6],["a","c",null,7],["a","c",null,8]]]],"leftLines":13,"rightLines":8,"editedLines":[10,5],"identical":false}],["a\nế\nc\nx\nx\n🚀\n\n\n🚀","🚀\n🚀\n\n\nx\n\nx\n\n",{"rows":[["d","a"],["d","ế"],["d","c"],["a","🚀"],["a","🚀"],["a",""],["a",""],["s","x"],["a",""],["s","x"],["d","🚀"],["s",""],["s",""],["d","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":9,"actualCount":9},{"added":[[1,"🚀"],[2,"🚀"],[3,""],[4,""],[6,""]],"removed":[[1,"a"],[2,"ế"],[3,"c"],[6,"🚀"],[9,"🚀"]],"hunks":[[1,3,1,4,[["d","a",1,null],["d","ế",2,null],["d","c",3,null],["a","🚀",null,1],["a","🚀",null,2],["a","",null,3],["a","",null,4]]],[5,0,6,1,[["a","",null,6]]],[6,1,8,0,[["d","🚀",6,null]]],[9,1,10,0,[["d","🚀",9,null]]]],"leftLines":9,"rightLines":9,"editedLines":[5,5],"identical":false}],["b\nc\n\nb\nx\nx\nc\n🚀\n\nế\n🚀","ế\na\nx\n\na\nc",{"rows":[["d","b"],["d","c"],["d",""],["d","b"],["d","x"],["a","ế"],["a","a"],["s","x"],["d","c"],["d","🚀"],["s",""],["d","ế"],["d","🚀"],["a","a"],["a","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":11,"actualCount":6},{"added":[[1,"ế"],[2,"a"],[5,"a"],[6,"c"]],"removed":[[1,"b"],[2,"c"],[3,""],[4,"b"],[5,"x"],[7,"c"],[8,"🚀"],[10,"ế"],[11,"🚀"]],"hunks":[[1,5,1,2,[["d","b",1,null],["d","c",2,null],["d","",3,null],["d","b",4,null],["d","x",5,null],["a","ế",null,1],["a","a",null,2]]],[7,2,4,0,[["d","c",7,null],["d","🚀",8,null]]],[10,2,5,2,[["d","ế",10,null],["d","🚀",11,null],["a","a",null,5],["a","c",null,6]]]],"leftLines":11,"rightLines":6,"editedLines":[9,4],"identical":false}],["x\nx\nb","\nb\nx\nb\nc\n\n🚀\nế\nb\nc\n🚀\na\nx",{"rows":[["d","x"],["a",""],["a","b"],["s","x"],["s","b"],["a","c"],["a",""],["a","🚀"],["a","ế"],["a","b"],["a","c"],["a","🚀"],["a","a"],["a","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":3,"actualCount":13},{"added":[[1,""],[2,"b"],[5,"c"],[6,""],[7,"🚀"],[8,"ế"],[9,"b"],[10,"c"],[11,"🚀"],[12,"a"],[13,"x"]],"removed":[[1,"x"]],"hunks":[[1,1,1,2,[["d","x",1,null],["a","",null,1],["a","b",null,2]]],[4,0,5,9,[["a","c",null,5],["a","",null,6],["a","🚀",null,7],["a","ế",null,8],["a","b",null,9],["a","c",null,10],["a","🚀",null,11],["a","a",null,12],["a","x",null,13]]]],"leftLines":3,"rightLines":13,"editedLines":[1,11],"identical":false}],["c\na\nc\nc\nế\nc\nb\na\nb\n\nc\na\n🚀","\na\n\nế\n\nx",{"rows":[["d","c"],["a",""],["s","a"],["d","c"],["d","c"],["a",""],["s","ế"],["d","c"],["d","b"],["d","a"],["d","b"],["s",""],["d","c"],["d","a"],["d","🚀"],["a","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":13,"actualCount":6},{"added":[[1,""],[3,""],[6,"x"]],"removed":[[1,"c"],[3,"c"],[4,"c"],[6,"c"],[7,"b"],[8,"a"],[9,"b"],[11,"c"],[12,"a"],[13,"🚀"]],"hunks":[[1,1,1,1,[["d","c",1,null],["a","",null,1]]],[3,2,3,1,[["d","c",3,null],["d","c",4,null],["a","",null,3]]],[6,4,5,0,[["d","c",6,null],["d","b",7,null],["d","a",8,null],["d","b",9,null]]],[11,3,6,1,[["d","c",11,null],["d","a",12,null],["d","🚀",13,null],["a","x",null,6]]]],"leftLines":13,"rightLines":6,"editedLines":[10,3],"identical":false}],["x\nc\nc\n\nế\n🚀\n\nb\nb\nb\nế\n🚀\na","b\nc\nb\nế\nx\nx\nb\n\na",{"rows":[["d","x"],["d","c"],["d","c"],["d",""],["d","ế"],["d","🚀"],["d",""],["s","b"],["d","b"],["a","c"],["s","b"],["s","ế"],["d","🚀"],["a","x"],["a","x"],["a","b"],["a",""],["s","a"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":13,"actualCount":9},{"added":[[2,"c"],[5,"x"],[6,"x"],[7,"b"],[8,""]],"removed":[[1,"x"],[2,"c"],[3,"c"],[4,""],[5,"ế"],[6,"🚀"],[7,""],[9,"b"],[12,"🚀"]],"hunks":[[1,7,1,0,[["d","x",1,null],["d","c",2,null],["d","c",3,null],["d","",4,null],["d","ế",5,null],["d","🚀",6,null],["d","",7,null]]],[9,1,2,1,[["d","b",9,null],["a","c",null,2]]],[12,1,5,4,[["d","🚀",12,null],["a","x",null,5],["a","x",null,6],["a","b",null,7],["a","",null,8]]]],"leftLines":13,"rightLines":9,"editedLines":[9,5],"identical":false}],["x\nế\n\na\nc\nb","x\nc",{"rows":[["s","x"],["d","ế"],["d",""],["d","a"],["s","c"],["d","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":6,"actualCount":2},{"added":[],"removed":[[2,"ế"],[3,""],[4,"a"],[6,"b"]],"hunks":[[2,3,2,0,[["d","ế",2,null],["d","",3,null],["d","a",4,null]]],[6,1,3,0,[["d","b",6,null]]]],"leftLines":6,"rightLines":2,"editedLines":[4,0],"identical":false}],["","a\nc\nế\nc\nế\nx\n\na\n\nx\nb\n\nb",{"rows":[["a","a"],["a","c"],["a","ế"],["a","c"],["a","ế"],["a","x"],["s",""],["a","a"],["a",""],["a","x"],["a","b"],["a",""],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":13},{"added":[[1,"a"],[2,"c"],[3,"ế"],[4,"c"],[5,"ế"],[6,"x"],[8,"a"],[9,""],[10,"x"],[11,"b"],[12,""],[13,"b"]],"removed":[],"hunks":[[1,0,1,6,[["a","a",null,1],["a","c",null,2],["a","ế",null,3],["a","c",null,4],["a","ế",null,5],["a","x",null,6]]],[2,0,8,6,[["a","a",null,8],["a","",null,9],["a","x",null,10],["a","b",null,11],["a","",null,12],["a","b",null,13]]]],"leftLines":1,"rightLines":13,"editedLines":[0,12],"identical":false}],["a\n🚀\n🚀\n","a\n\n\n\nế\n\n\nb",{"rows":[["s","a"],["d","🚀"],["d","🚀"],["s",""],["a",""],["a",""],["a","ế"],["a",""],["a",""],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":4,"actualCount":8},{"added":[[3,""],[4,""],[5,"ế"],[6,""],[7,""],[8,"b"]],"removed":[[2,"🚀"],[3,"🚀"]],"hunks":[[2,2,2,0,[["d","🚀",2,null],["d","🚀",3,null]]],[5,0,3,6,[["a","",null,3],["a","",null,4],["a","ế",null,5],["a","",null,6],["a","",null,7],["a","b",null,8]]]],"leftLines":4,"rightLines":8,"editedLines":[2,6],"identical":false}],["\na\na\na\n\n🚀","b\nế\na\na\na\nb\n\nx",{"rows":[["d",""],["a","b"],["a","ế"],["s","a"],["s","a"],["s","a"],["a","b"],["s",""],["d","🚀"],["a","x"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":6,"actualCount":8},{"added":[[1,"b"],[2,"ế"],[6,"b"],[8,"x"]],"removed":[[1,""],[6,"🚀"]],"hunks":[[1,1,1,2,[["d","",1,null],["a","b",null,1],["a","ế",null,2]]],[5,0,6,1,[["a","b",null,6]]],[6,1,8,1,[["d","🚀",6,null],["a","x",null,8]]]],"leftLines":6,"rightLines":8,"editedLines":[2,4],"identical":false}],["🚀","",{"rows":[["d","🚀"],["a",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,""]],"removed":[[1,"🚀"]],"hunks":[[1,1,1,1,[["d","🚀",1,null],["a","",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["c\nế","b\n🚀",{"rows":[["d","c"],["d","ế"],["a","b"],["a","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":2,"actualCount":2},{"added":[[1,"b"],[2,"🚀"]],"removed":[[1,"c"],[2,"ế"]],"hunks":[[1,2,1,2,[["d","c",1,null],["d","ế",2,null],["a","b",null,1],["a","🚀",null,2]]]],"leftLines":2,"rightLines":2,"editedLines":[2,2],"identical":false}],["\nx\na\nc\nc\n\nx\n","b\nc\nx\n",{"rows":[["d",""],["d","x"],["d","a"],["d","c"],["a","b"],["s","c"],["d",""],["s","x"],["s",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":8,"actualCount":4},{"added":[[1,"b"]],"removed":[[1,""],[2,"x"],[3,"a"],[4,"c"],[6,""]],"hunks":[[1,4,1,1,[["d","",1,null],["d","x",2,null],["d","a",3,null],["d","c",4,null],["a","b",null,1]]],[6,1,3,0,[["d","",6,null]]]],"leftLines":8,"rightLines":4,"editedLines":[5,1],"identical":false}],["","b",{"rows":[["d",""],["a","b"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":1,"actualCount":1},{"added":[[1,"b"]],"removed":[[1,""]],"hunks":[[1,1,1,1,[["d","",1,null],["a","b",null,1]]]],"leftLines":1,"rightLines":1,"editedLines":[1,1],"identical":false}],["🚀\nế\nế\nb\nế\nx\nb\n🚀","ế\nb\n🚀\nc\n\nb\n🚀",{"rows":[["d","🚀"],["s","ế"],["d","ế"],["s","b"],["d","ế"],["d","x"],["a","🚀"],["a","c"],["a",""],["s","b"],["s","🚀"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":8,"actualCount":7},{"added":[[3,"🚀"],[4,"c"],[5,""]],"removed":[[1,"🚀"],[3,"ế"],[5,"ế"],[6,"x"]],"hunks":[[1,1,1,0,[["d","🚀",1,null]]],[3,1,2,0,[["d","ế",3,null]]],[5,2,3,3,[["d","ế",5,null],["d","x",6,null],["a","🚀",null,3],["a","c",null,4],["a","",null,5]]]],"leftLines":8,"rightLines":7,"editedLines":[4,3],"identical":false}],["🚀\n\nc\nc\n\nb\nc","x\nb\na\nế",{"rows":[["d","🚀"],["d",""],["d","c"],["d","c"],["d",""],["a","x"],["s","b"],["d","c"],["a","a"],["a","ế"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":7,"actualCount":4},{"added":[[1,"x"],[3,"a"],[4,"ế"]],"removed":[[1,"🚀"],[2,""],[3,"c"],[4,"c"],[5,""],[7,"c"]],"hunks":[[1,5,1,1,[["d","🚀",1,null],["d","",2,null],["d","c",3,null],["d","c",4,null],["d","",5,null],["a","x",null,1]]],[7,1,3,2,[["d","c",7,null],["a","a",null,3],["a","ế",null,4]]]],"leftLines":7,"rightLines":4,"editedLines":[6,3],"identical":false}],["a\na\n🚀\n🚀","b\nế\nế",{"rows":[["d","a"],["d","a"],["d","🚀"],["d","🚀"],["a","b"],["a","ế"],["a","ế"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":4,"actualCount":3},{"added":[[1,"b"],[2,"ế"],[3,"ế"]],"removed":[[1,"a"],[2,"a"],[3,"🚀"],[4,"🚀"]],"hunks":[[1,4,1,3,[["d","a",1,null],["d","a",2,null],["d","🚀",3,null],["d","🚀",4,null],["a","b",null,1],["a","ế",null,2],["a","ế",null,3]]]],"leftLines":4,"rightLines":3,"editedLines":[4,3],"identical":false}],["c\nx\n\na\nế\na\n🚀\n\nc\n\na\nc","🚀",{"rows":[["d","c"],["d","x"],["d",""],["d","a"],["d","ế"],["d","a"],["s","🚀"],["d",""],["d","c"],["d",""],["d","a"],["d","c"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":12,"actualCount":1},{"added":[],"removed":[[1,"c"],[2,"x"],[3,""],[4,"a"],[5,"ế"],[6,"a"],[8,""],[9,"c"],[10,""],[11,"a"],[12,"c"]],"hunks":[[1,6,1,0,[["d","c",1,null],["d","x",2,null],["d","",3,null],["d","a",4,null],["d","ế",5,null],["d","a",6,null]]],[8,5,2,0,[["d","",8,null],["d","c",9,null],["d","",10,null],["d","a",11,null],["d","c",12,null]]]],"leftLines":12,"rightLines":1,"editedLines":[11,0],"identical":false}],["a\n🚀\na\n🚀\n\nb\nb\na\nc\n\na\n","🚀\na\nc\nế\n🚀\n🚀\nế\nc\nb\nb\nx\n",{"rows":[["d","a"],["s","🚀"],["s","a"],["a","c"],["a","ế"],["s","🚀"],["d",""],["a","🚀"],["a","ế"],["a","c"],["s","b"],["s","b"],["d","a"],["d","c"],["d",""],["d","a"],["a","x"],["s",""]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":12,"actualCount":12},{"added":[[3,"c"],[4,"ế"],[6,"🚀"],[7,"ế"],[8,"c"],[11,"x"]],"removed":[[1,"a"],[5,""],[8,"a"],[9,"c"],[10,""],[11,"a"]],"hunks":[[1,1,1,0,[["d","a",1,null]]],[4,0,3,2,[["a","c",null,3],["a","ế",null,4]]],[5,1,6,3,[["d","",5,null],["a","🚀",null,6],["a","ế",null,7],["a","c",null,8]]],[8,4,11,1,[["d","a",8,null],["d","c",9,null],["d","",10,null],["d","a",11,null],["a","x",null,11]]]],"leftLines":12,"rightLines":12,"editedLines":[6,6],"identical":false}]],"big":[[{"expLines":400,"actLines":400,"expMid":null,"actMid":null,"cap":400},{"rows":[["s","L0"],["s","L1"],["s","L2"],["s","L3"],["s","L4"],["s","L5"],["s","L6"],["s","L7"],["s","L8"],["s","L9"],["s","L10"],["s","L11"],["s","L12"],["s","L13"],["s","L14"],["s","L15"],["s","L16"],["s","L17"],["s","L18"],["s","L19"],["s","L20"],["s","L21"],["s","L22"],["s","L23"],["s","L24"],["s","L25"],["s","L26"],["s","L27"],["s","L28"],["s","L29"],["s","L30"],["s","L31"],["s","L32"],["s","L33"],["s","L34"],["s","L35"],["s","L36"],["s","L37"],["s","L38"],["s","L39"],["s","L40"],["s","L41"],["s","L42"],["s","L43"],["s","L44"],["s","L45"],["s","L46"],["s","L47"],["s","L48"],["s","L49"],["s","L50"],["s","L51"],["s","L52"],["s","L53"],["s","L54"],["s","L55"],["s","L56"],["s","L57"],["s","L58"],["s","L59"],["s","L60"],["s","L61"],["s","L62"],["s","L63"],["s","L64"],["s","L65"],["s","L66"],["s","L67"],["s","L68"],["s","L69"],["s","L70"],["s","L71"],["s","L72"],["s","L73"],["s","L74"],["s","L75"],["s","L76"],["s","L77"],["s","L78"],["s","L79"],["s","L80"],["s","L81"],["s","L82"],["s","L83"],["s","L84"],["s","L85"],["s","L86"],["s","L87"],["s","L88"],["s","L89"],["s","L90"],["s","L91"],["s","L92"],["s","L93"],["s","L94"],["s","L95"],["s","L96"],["s","L97"],["s","L98"],["s","L99"],["s","L100"],["s","L101"],["s","L102"],["s","L103"],["s","L104"],["s","L105"],["s","L106"],["s","L107"],["s","L108"],["s","L109"],["s","L110"],["s","L111"],["s","L112"],["s","L113"],["s","L114"],["s","L115"],["s","L116"],["s","L117"],["s","L118"],["s","L119"],["s","L120"],["s","L121"],["s","L122"],["s","L123"],["s","L124"],["s","L125"],["s","L126"],["s","L127"],["s","L128"],["s","L129"],["s","L130"],["s","L131"],["s","L132"],["s","L133"],["s","L134"],["s","L135"],["s","L136"],["s","L137"],["s","L138"],["s","L139"],["s","L140"],["s","L141"],["s","L142"],["s","L143"],["s","L144"],["s","L145"],["s","L146"],["s","L147"],["s","L148"],["s","L149"],["s","L150"],["s","L151"],["s","L152"],["s","L153"],["s","L154"],["s","L155"],["s","L156"],["s","L157"],["s","L158"],["s","L159"],["s","L160"],["s","L161"],["s","L162"],["s","L163"],["s","L164"],["s","L165"],["s","L166"],["s","L167"],["s","L168"],["s","L169"],["s","L170"],["s","L171"],["s","L172"],["s","L173"],["s","L174"],["s","L175"],["s","L176"],["s","L177"],["s","L178"],["s","L179"],["s","L180"],["s","L181"],["s","L182"],["s","L183"],["s","L184"],["s","L185"],["s","L186"],["s","L187"],["s","L188"],["s","L189"],["s","L190"],["s","L191"],["s","L192"],["s","L193"],["s","L194"],["s","L195"],["s","L196"],["s","L197"],["s","L198"],["s","L199"],["s","L200"],["s","L201"],["s","L202"],["s","L203"],["s","L204"],["s","L205"],["s","L206"],["s","L207"],["s","L208"],["s","L209"],["s","L210"],["s","L211"],["s","L212"],["s","L213"],["s","L214"],["s","L215"],["s","L216"],["s","L217"],["s","L218"],["s","L219"],["s","L220"],["s","L221"],["s","L222"],["s","L223"],["s","L224"],["s","L225"],["s","L226"],["s","L227"],["s","L228"],["s","L229"],["s","L230"],["s","L231"],["s","L232"],["s","L233"],["s","L234"],["s","L235"],["s","L236"],["s","L237"],["s","L238"],["s","L239"],["s","L240"],["s","L241"],["s","L242"],["s","L243"],["s","L244"],["s","L245"],["s","L246"],["s","L247"],["s","L248"],["s","L249"],["s","L250"],["s","L251"],["s","L252"],["s","L253"],["s","L254"],["s","L255"],["s","L256"],["s","L257"],["s","L258"],["s","L259"],["s","L260"],["s","L261"],["s","L262"],["s","L263"],["s","L264"],["s","L265"],["s","L266"],["s","L267"],["s","L268"],["s","L269"],["s","L270"],["s","L271"],["s","L272"],["s","L273"],["s","L274"],["s","L275"],["s","L276"],["s","L277"],["s","L278"],["s","L279"],["s","L280"],["s","L281"],["s","L282"],["s","L283"],["s","L284"],["s","L285"],["s","L286"],["s","L287"],["s","L288"],["s","L289"],["s","L290"],["s","L291"],["s","L292"],["s","L293"],["s","L294"],["s","L295"],["s","L296"],["s","L297"],["s","L298"],["s","L299"],["s","L300"],["s","L301"],["s","L302"],["s","L303"],["s","L304"],["s","L305"],["s","L306"],["s","L307"],["s","L308"],["s","L309"],["s","L310"],["s","L311"],["s","L312"],["s","L313"],["s","L314"],["s","L315"],["s","L316"],["s","L317"],["s","L318"],["s","L319"],["s","L320"],["s","L321"],["s","L322"],["s","L323"],["s","L324"],["s","L325"],["s","L326"],["s","L327"],["s","L328"],["s","L329"],["s","L330"],["s","L331"],["s","L332"],["s","L333"],["s","L334"],["s","L335"],["s","L336"],["s","L337"],["s","L338"],["s","L339"],["s","L340"],["s","L341"],["s","L342"],["s","L343"],["s","L344"],["s","L345"],["s","L346"],["s","L347"],["s","L348"],["s","L349"],["s","L350"],["s","L351"],["s","L352"],["s","L353"],["s","L354"],["s","L355"],["s","L356"],["s","L357"],["s","L358"],["s","L359"],["s","L360"],["s","L361"],["s","L362"],["s","L363"],["s","L364"],["s","L365"],["s","L366"],["s","L367"],["s","L368"],["s","L369"],["s","L370"],["s","L371"],["s","L372"],["s","L373"],["s","L374"],["s","L375"],["s","L376"],["s","L377"],["s","L378"],["s","L379"],["s","L380"],["s","L381"],["s","L382"],["s","L383"],["s","L384"],["s","L385"],["s","L386"],["s","L387"],["s","L388"],["s","L389"],["s","L390"],["s","L391"],["s","L392"],["s","L393"],["s","L394"],["s","L395"],["s","L396"],["s","L397"],["s","L398"],["s","L399"]],"truncatedExpected":false,"truncatedActual":false,"expectedCount":400,"actualCount":400}],[{"expLines":401,"actLines":300,"expMid":null,"actMid":null,"cap":400},{"rows":[["s","L0"],["s","L1"],["s","L2"],["s","L3"],["s","L4"],["s","L5"],["s","L6"],["s","L7"],["s","L8"],["s","L9"],["s","L10"],["s","L11"],["s","L12"],["s","L13"],["s","L14"],["s","L15"],["s","L16"],["s","L17"],["s","L18"],["s","L19"],["s","L20"],["s","L21"],["s","L22"],["s","L23"],["s","L24"],["s","L25"],["s","L26"],["s","L27"],["s","L28"],["s","L29"],["s","L30"],["s","L31"],["s","L32"],["s","L33"],["s","L34"],["s","L35"],["s","L36"],["s","L37"],["s","L38"],["s","L39"],["s","L40"],["s","L41"],["s","L42"],["s","L43"],["s","L44"],["s","L45"],["s","L46"],["s","L47"],["s","L48"],["s","L49"],["s","L50"],["s","L51"],["s","L52"],["s","L53"],["s","L54"],["s","L55"],["s","L56"],["s","L57"],["s","L58"],["s","L59"],["s","L60"],["s","L61"],["s","L62"],["s","L63"],["s","L64"],["s","L65"],["s","L66"],["s","L67"],["s","L68"],["s","L69"],["s","L70"],["s","L71"],["s","L72"],["s","L73"],["s","L74"],["s","L75"],["s","L76"],["s","L77"],["s","L78"],["s","L79"],["s","L80"],["s","L81"],["s","L82"],["s","L83"],["s","L84"],["s","L85"],["s","L86"],["s","L87"],["s","L88"],["s","L89"],["s","L90"],["s","L91"],["s","L92"],["s","L93"],["s","L94"],["s","L95"],["s","L96"],["s","L97"],["s","L98"],["s","L99"],["s","L100"],["s","L101"],["s","L102"],["s","L103"],["s","L104"],["s","L105"],["s","L106"],["s","L107"],["s","L108"],["s","L109"],["s","L110"],["s","L111"],["s","L112"],["s","L113"],["s","L114"],["s","L115"],["s","L116"],["s","L117"],["s","L118"],["s","L119"],["s","L120"],["s","L121"],["s","L122"],["s","L123"],["s","L124"],["s","L125"],["s","L126"],["s","L127"],["s","L128"],["s","L129"],["s","L130"],["s","L131"],["s","L132"],["s","L133"],["s","L134"],["s","L135"],["s","L136"],["s","L137"],["s","L138"],["s","L139"],["s","L140"],["s","L141"],["s","L142"],["s","L143"],["s","L144"],["s","L145"],["s","L146"],["s","L147"],["s","L148"],["s","L149"],["s","L150"],["s","L151"],["s","L152"],["s","L153"],["s","L154"],["s","L155"],["s","L156"],["s","L157"],["s","L158"],["s","L159"],["s","L160"],["s","L161"],["s","L162"],["s","L163"],["s","L164"],["s","L165"],["s","L166"],["s","L167"],["s","L168"],["s","L169"],["s","L170"],["s","L171"],["s","L172"],["s","L173"],["s","L174"],["s","L175"],["s","L176"],["s","L177"],["s","L178"],["s","L179"],["s","L180"],["s","L181"],["s","L182"],["s","L183"],["s","L184"],["s","L185"],["s","L186"],["s","L187"],["s","L188"],["s","L189"],["s","L190"],["s","L191"],["s","L192"],["s","L193"],["s","L194"],["s","L195"],["s","L196"],["s","L197"],["s","L198"],["s","L199"],["s","L200"],["s","L201"],["s","L202"],["s","L203"],["s","L204"],["s","L205"],["s","L206"],["s","L207"],["s","L208"],["s","L209"],["s","L210"],["s","L211"],["s","L212"],["s","L213"],["s","L214"],["s","L215"],["s","L216"],["s","L217"],["s","L218"],["s","L219"],["s","L220"],["s","L221"],["s","L222"],["s","L223"],["s","L224"],["s","L225"],["s","L226"],["s","L227"],["s","L228"],["s","L229"],["s","L230"],["s","L231"],["s","L232"],["s","L233"],["s","L234"],["s","L235"],["s","L236"],["s","L237"],["s","L238"],["s","L239"],["s","L240"],["s","L241"],["s","L242"],["s","L243"],["s","L244"],["s","L245"],["s","L246"],["s","L247"],["s","L248"],["s","L249"],["s","L250"],["s","L251"],["s","L252"],["s","L253"],["s","L254"],["s","L255"],["s","L256"],["s","L257"],["s","L258"],["s","L259"],["s","L260"],["s","L261"],["s","L262"],["s","L263"],["s","L264"],["s","L265"],["s","L266"],["s","L267"],["s","L268"],["s","L269"],["s","L270"],["s","L271"],["s","L272"],["s","L273"],["s","L274"],["s","L275"],["s","L276"],["s","L277"],["s","L278"],["s","L279"],["s","L280"],["s","L281"],["s","L282"],["s","L283"],["s","L284"],["s","L285"],["s","L286"],["s","L287"],["s","L288"],["s","L289"],["s","L290"],["s","L291"],["s","L292"],["s","L293"],["s","L294"],["s","L295"],["s","L296"],["s","L297"],["s","L298"],["s","L299"],["d","L300"],["d","L301"],["d","L302"],["d","L303"],["d","L304"],["d","L305"],["d","L306"],["d","L307"],["d","L308"],["d","L309"],["d","L310"],["d","L311"],["d","L312"],["d","L313"],["d","L314"],["d","L315"],["d","L316"],["d","L317"],["d","L318"],["d","L319"],["d","L320"],["d","L321"],["d","L322"],["d","L323"],["d","L324"],["d","L325"],["d","L326"],["d","L327"],["d","L328"],["d","L329"],["d","L330"],["d","L331"],["d","L332"],["d","L333"],["d","L334"],["d","L335"],["d","L336"],["d","L337"],["d","L338"],["d","L339"],["d","L340"],["d","L341"],["d","L342"],["d","L343"],["d","L344"],["d","L345"],["d","L346"],["d","L347"],["d","L348"],["d","L349"],["d","L350"],["d","L351"],["d","L352"],["d","L353"],["d","L354"],["d","L355"],["d","L356"],["d","L357"],["d","L358"],["d","L359"],["d","L360"],["d","L361"],["d","L362"],["d","L363"],["d","L364"],["d","L365"],["d","L366"],["d","L367"],["d","L368"],["d","L369"],["d","L370"],["d","L371"],["d","L372"],["d","L373"],["d","L374"],["d","L375"],["d","L376"],["d","L377"],["d","L378"],["d","L379"],["d","L380"],["d","L381"],["d","L382"],["d","L383"],["d","L384"],["d","L385"],["d","L386"],["d","L387"],["d","L388"],["d","L389"],["d","L390"],["d","L391"],["d","L392"],["d","L393"],["d","L394"],["d","L395"],["d","L396"],["d","L397"],["d","L398"],["d","L399"]],"truncatedExpected":true,"truncatedActual":false,"expectedCount":401,"actualCount":300}],[{"expLines":300,"actLines":401,"expMid":null,"actMid":null,"cap":400},{"rows":[["s","L0"],["s","L1"],["s","L2"],["s","L3"],["s","L4"],["s","L5"],["s","L6"],["s","L7"],["s","L8"],["s","L9"],["s","L10"],["s","L11"],["s","L12"],["s","L13"],["s","L14"],["s","L15"],["s","L16"],["s","L17"],["s","L18"],["s","L19"],["s","L20"],["s","L21"],["s","L22"],["s","L23"],["s","L24"],["s","L25"],["s","L26"],["s","L27"],["s","L28"],["s","L29"],["s","L30"],["s","L31"],["s","L32"],["s","L33"],["s","L34"],["s","L35"],["s","L36"],["s","L37"],["s","L38"],["s","L39"],["s","L40"],["s","L41"],["s","L42"],["s","L43"],["s","L44"],["s","L45"],["s","L46"],["s","L47"],["s","L48"],["s","L49"],["s","L50"],["s","L51"],["s","L52"],["s","L53"],["s","L54"],["s","L55"],["s","L56"],["s","L57"],["s","L58"],["s","L59"],["s","L60"],["s","L61"],["s","L62"],["s","L63"],["s","L64"],["s","L65"],["s","L66"],["s","L67"],["s","L68"],["s","L69"],["s","L70"],["s","L71"],["s","L72"],["s","L73"],["s","L74"],["s","L75"],["s","L76"],["s","L77"],["s","L78"],["s","L79"],["s","L80"],["s","L81"],["s","L82"],["s","L83"],["s","L84"],["s","L85"],["s","L86"],["s","L87"],["s","L88"],["s","L89"],["s","L90"],["s","L91"],["s","L92"],["s","L93"],["s","L94"],["s","L95"],["s","L96"],["s","L97"],["s","L98"],["s","L99"],["s","L100"],["s","L101"],["s","L102"],["s","L103"],["s","L104"],["s","L105"],["s","L106"],["s","L107"],["s","L108"],["s","L109"],["s","L110"],["s","L111"],["s","L112"],["s","L113"],["s","L114"],["s","L115"],["s","L116"],["s","L117"],["s","L118"],["s","L119"],["s","L120"],["s","L121"],["s","L122"],["s","L123"],["s","L124"],["s","L125"],["s","L126"],["s","L127"],["s","L128"],["s","L129"],["s","L130"],["s","L131"],["s","L132"],["s","L133"],["s","L134"],["s","L135"],["s","L136"],["s","L137"],["s","L138"],["s","L139"],["s","L140"],["s","L141"],["s","L142"],["s","L143"],["s","L144"],["s","L145"],["s","L146"],["s","L147"],["s","L148"],["s","L149"],["s","L150"],["s","L151"],["s","L152"],["s","L153"],["s","L154"],["s","L155"],["s","L156"],["s","L157"],["s","L158"],["s","L159"],["s","L160"],["s","L161"],["s","L162"],["s","L163"],["s","L164"],["s","L165"],["s","L166"],["s","L167"],["s","L168"],["s","L169"],["s","L170"],["s","L171"],["s","L172"],["s","L173"],["s","L174"],["s","L175"],["s","L176"],["s","L177"],["s","L178"],["s","L179"],["s","L180"],["s","L181"],["s","L182"],["s","L183"],["s","L184"],["s","L185"],["s","L186"],["s","L187"],["s","L188"],["s","L189"],["s","L190"],["s","L191"],["s","L192"],["s","L193"],["s","L194"],["s","L195"],["s","L196"],["s","L197"],["s","L198"],["s","L199"],["s","L200"],["s","L201"],["s","L202"],["s","L203"],["s","L204"],["s","L205"],["s","L206"],["s","L207"],["s","L208"],["s","L209"],["s","L210"],["s","L211"],["s","L212"],["s","L213"],["s","L214"],["s","L215"],["s","L216"],["s","L217"],["s","L218"],["s","L219"],["s","L220"],["s","L221"],["s","L222"],["s","L223"],["s","L224"],["s","L225"],["s","L226"],["s","L227"],["s","L228"],["s","L229"],["s","L230"],["s","L231"],["s","L232"],["s","L233"],["s","L234"],["s","L235"],["s","L236"],["s","L237"],["s","L238"],["s","L239"],["s","L240"],["s","L241"],["s","L242"],["s","L243"],["s","L244"],["s","L245"],["s","L246"],["s","L247"],["s","L248"],["s","L249"],["s","L250"],["s","L251"],["s","L252"],["s","L253"],["s","L254"],["s","L255"],["s","L256"],["s","L257"],["s","L258"],["s","L259"],["s","L260"],["s","L261"],["s","L262"],["s","L263"],["s","L264"],["s","L265"],["s","L266"],["s","L267"],["s","L268"],["s","L269"],["s","L270"],["s","L271"],["s","L272"],["s","L273"],["s","L274"],["s","L275"],["s","L276"],["s","L277"],["s","L278"],["s","L279"],["s","L280"],["s","L281"],["s","L282"],["s","L283"],["s","L284"],["s","L285"],["s","L286"],["s","L287"],["s","L288"],["s","L289"],["s","L290"],["s","L291"],["s","L292"],["s","L293"],["s","L294"],["s","L295"],["s","L296"],["s","L297"],["s","L298"],["s","L299"],["a","L300"],["a","L301"],["a","L302"],["a","L303"],["a","L304"],["a","L305"],["a","L306"],["a","L307"],["a","L308"],["a","L309"],["a","L310"],["a","L311"],["a","L312"],["a","L313"],["a","L314"],["a","L315"],["a","L316"],["a","L317"],["a","L318"],["a","L319"],["a","L320"],["a","L321"],["a","L322"],["a","L323"],["a","L324"],["a","L325"],["a","L326"],["a","L327"],["a","L328"],["a","L329"],["a","L330"],["a","L331"],["a","L332"],["a","L333"],["a","L334"],["a","L335"],["a","L336"],["a","L337"],["a","L338"],["a","L339"],["a","L340"],["a","L341"],["a","L342"],["a","L343"],["a","L344"],["a","L345"],["a","L346"],["a","L347"],["a","L348"],["a","L349"],["a","L350"],["a","L351"],["a","L352"],["a","L353"],["a","L354"],["a","L355"],["a","L356"],["a","L357"],["a","L358"],["a","L359"],["a","L360"],["a","L361"],["a","L362"],["a","L363"],["a","L364"],["a","L365"],["a","L366"],["a","L367"],["a","L368"],["a","L369"],["a","L370"],["a","L371"],["a","L372"],["a","L373"],["a","L374"],["a","L375"],["a","L376"],["a","L377"],["a","L378"],["a","L379"],["a","L380"],["a","L381"],["a","L382"],["a","L383"],["a","L384"],["a","L385"],["a","L386"],["a","L387"],["a","L388"],["a","L389"],["a","L390"],["a","L391"],["a","L392"],["a","L393"],["a","L394"],["a","L395"],["a","L396"],["a","L397"],["a","L398"],["a","L399"]],"truncatedExpected":false,"truncatedActual":true,"expectedCount":300,"actualCount":401}],[{"expLines":401,"actLines":401,"expMid":[200,"MID"],"actMid":null,"cap":400},{"rows":[["s","L0"],["s","L1"],["s","L2"],["s","L3"],["s","L4"],["s","L5"],["s","L6"],["s","L7"],["s","L8"],["s","L9"],["s","L10"],["s","L11"],["s","L12"],["s","L13"],["s","L14"],["s","L15"],["s","L16"],["s","L17"],["s","L18"],["s","L19"],["s","L20"],["s","L21"],["s","L22"],["s","L23"],["s","L24"],["s","L25"],["s","L26"],["s","L27"],["s","L28"],["s","L29"],["s","L30"],["s","L31"],["s","L32"],["s","L33"],["s","L34"],["s","L35"],["s","L36"],["s","L37"],["s","L38"],["s","L39"],["s","L40"],["s","L41"],["s","L42"],["s","L43"],["s","L44"],["s","L45"],["s","L46"],["s","L47"],["s","L48"],["s","L49"],["s","L50"],["s","L51"],["s","L52"],["s","L53"],["s","L54"],["s","L55"],["s","L56"],["s","L57"],["s","L58"],["s","L59"],["s","L60"],["s","L61"],["s","L62"],["s","L63"],["s","L64"],["s","L65"],["s","L66"],["s","L67"],["s","L68"],["s","L69"],["s","L70"],["s","L71"],["s","L72"],["s","L73"],["s","L74"],["s","L75"],["s","L76"],["s","L77"],["s","L78"],["s","L79"],["s","L80"],["s","L81"],["s","L82"],["s","L83"],["s","L84"],["s","L85"],["s","L86"],["s","L87"],["s","L88"],["s","L89"],["s","L90"],["s","L91"],["s","L92"],["s","L93"],["s","L94"],["s","L95"],["s","L96"],["s","L97"],["s","L98"],["s","L99"],["s","L100"],["s","L101"],["s","L102"],["s","L103"],["s","L104"],["s","L105"],["s","L106"],["s","L107"],["s","L108"],["s","L109"],["s","L110"],["s","L111"],["s","L112"],["s","L113"],["s","L114"],["s","L115"],["s","L116"],["s","L117"],["s","L118"],["s","L119"],["s","L120"],["s","L121"],["s","L122"],["s","L123"],["s","L124"],["s","L125"],["s","L126"],["s","L127"],["s","L128"],["s","L129"],["s","L130"],["s","L131"],["s","L132"],["s","L133"],["s","L134"],["s","L135"],["s","L136"],["s","L137"],["s","L138"],["s","L139"],["s","L140"],["s","L141"],["s","L142"],["s","L143"],["s","L144"],["s","L145"],["s","L146"],["s","L147"],["s","L148"],["s","L149"],["s","L150"],["s","L151"],["s","L152"],["s","L153"],["s","L154"],["s","L155"],["s","L156"],["s","L157"],["s","L158"],["s","L159"],["s","L160"],["s","L161"],["s","L162"],["s","L163"],["s","L164"],["s","L165"],["s","L166"],["s","L167"],["s","L168"],["s","L169"],["s","L170"],["s","L171"],["s","L172"],["s","L173"],["s","L174"],["s","L175"],["s","L176"],["s","L177"],["s","L178"],["s","L179"],["s","L180"],["s","L181"],["s","L182"],["s","L183"],["s","L184"],["s","L185"],["s","L186"],["s","L187"],["s","L188"],["s","L189"],["s","L190"],["s","L191"],["s","L192"],["s","L193"],["s","L194"],["s","L195"],["s","L196"],["s","L197"],["s","L198"],["s","L199"],["d","MID"],["a","L200"],["s","L201"],["s","L202"],["s","L203"],["s","L204"],["s","L205"],["s","L206"],["s","L207"],["s","L208"],["s","L209"],["s","L210"],["s","L211"],["s","L212"],["s","L213"],["s","L214"],["s","L215"],["s","L216"],["s","L217"],["s","L218"],["s","L219"],["s","L220"],["s","L221"],["s","L222"],["s","L223"],["s","L224"],["s","L225"],["s","L226"],["s","L227"],["s","L228"],["s","L229"],["s","L230"],["s","L231"],["s","L232"],["s","L233"],["s","L234"],["s","L235"],["s","L236"],["s","L237"],["s","L238"],["s","L239"],["s","L240"],["s","L241"],["s","L242"],["s","L243"],["s","L244"],["s","L245"],["s","L246"],["s","L247"],["s","L248"],["s","L249"],["s","L250"],["s","L251"],["s","L252"],["s","L253"],["s","L254"],["s","L255"],["s","L256"],["s","L257"],["s","L258"],["s","L259"],["s","L260"],["s","L261"],["s","L262"],["s","L263"],["s","L264"],["s","L265"],["s","L266"],["s","L267"],["s","L268"],["s","L269"],["s","L270"],["s","L271"],["s","L272"],["s","L273"],["s","L274"],["s","L275"],["s","L276"],["s","L277"],["s","L278"],["s","L279"],["s","L280"],["s","L281"],["s","L282"],["s","L283"],["s","L284"],["s","L285"],["s","L286"],["s","L287"],["s","L288"],["s","L289"],["s","L290"],["s","L291"],["s","L292"],["s","L293"],["s","L294"],["s","L295"],["s","L296"],["s","L297"],["s","L298"],["s","L299"],["s","L300"],["s","L301"],["s","L302"],["s","L303"],["s","L304"],["s","L305"],["s","L306"],["s","L307"],["s","L308"],["s","L309"],["s","L310"],["s","L311"],["s","L312"],["s","L313"],["s","L314"],["s","L315"],["s","L316"],["s","L317"],["s","L318"],["s","L319"],["s","L320"],["s","L321"],["s","L322"],["s","L323"],["s","L324"],["s","L325"],["s","L326"],["s","L327"],["s","L328"],["s","L329"],["s","L330"],["s","L331"],["s","L332"],["s","L333"],["s","L334"],["s","L335"],["s","L336"],["s","L337"],["s","L338"],["s","L339"],["s","L340"],["s","L341"],["s","L342"],["s","L343"],["s","L344"],["s","L345"],["s","L346"],["s","L347"],["s","L348"],["s","L349"],["s","L350"],["s","L351"],["s","L352"],["s","L353"],["s","L354"],["s","L355"],["s","L356"],["s","L357"],["s","L358"],["s","L359"],["s","L360"],["s","L361"],["s","L362"],["s","L363"],["s","L364"],["s","L365"],["s","L366"],["s","L367"],["s","L368"],["s","L369"],["s","L370"],["s","L371"],["s","L372"],["s","L373"],["s","L374"],["s","L375"],["s","L376"],["s","L377"],["s","L378"],["s","L379"],["s","L380"],["s","L381"],["s","L382"],["s","L383"],["s","L384"],["s","L385"],["s","L386"],["s","L387"],["s","L388"],["s","L389"],["s","L390"],["s","L391"],["s","L392"],["s","L393"],["s","L394"],["s","L395"],["s","L396"],["s","L397"],["s","L398"],["s","L399"]],"truncatedExpected":true,"truncatedActual":true,"expectedCount":401,"actualCount":401}],[{"expLines":401,"actLines":401,"expMid":null,"actMid":[200,"MID"],"cap":10},{"rows":[["s","L0"],["s","L1"],["s","L2"],["s","L3"],["s","L4"],["s","L5"],["s","L6"],["s","L7"],["s","L8"],["s","L9"]],"truncatedExpected":true,"truncatedActual":true,"expectedCount":401,"actualCount":401}],[{"expLines":4,"actLines":3,"customText":["a\nb\nc\nd","a\nx\nd"],"cap":2},{"rows":[["s","a"],["d","b"],["a","x"]],"truncatedExpected":true,"truncatedActual":true,"expectedCount":4,"actualCount":3}]],"hist2000":[{"label":"2000-identical","added":[],"removed":[],"editedLines":{"left":0,"right":0},"leftLines":2000,"rightLines":2000,"identical":true,"hunkCount":0},{"label":"2000-one-change","added":[{"line":501,"text":"CHANGED"}],"removed":[{"line":501,"text":"H500"}],"editedLines":{"left":1,"right":1},"leftLines":2000,"rightLines":2000,"identical":false,"hunkCount":1}]};

const HEAD_OP_CHAR = { equal: 's', delete: 'd', insert: 'a' };
const VIEW_TYPE_TO_LCS = { same: 'equal', del: 'delete', add: 'insert' };

function expandLineDiff(d) {
    return {
        rows: d.rows.map(([t, text]) => ({
            type: t === 's' ? 'same' : t === 'd' ? 'del' : 'add',
            text,
        })),
        truncatedExpected: d.truncatedExpected,
        truncatedActual: d.truncatedActual,
        expectedCount: d.expectedCount,
        actualCount: d.actualCount,
    };
}

function expandVersionDiff(v) {
    return {
        added: v.added.map(([line, text]) => ({ line, text })),
        removed: v.removed.map(([line, text]) => ({ line, text })),
        hunks: v.hunks.map(([fromStart, fromCount, toStart, toCount, rows]) => ({
            fromStart,
            fromCount,
            toStart,
            toCount,
            rows: rows.map(([t, text, leftLine, rightLine]) => ({
                type: t === 's' ? 'same' : t === 'd' ? 'del' : 'add',
                text,
                leftLine,
                rightLine,
            })),
        })),
        leftLines: v.leftLines,
        rightLines: v.rightLines,
        editedLines: { left: v.editedLines[0], right: v.editedLines[1] },
        identical: v.identical,
    };
}

// Independent suffix-LCS length table (oracle for length and tie-break checks).
function lcsLengthTable(a, b) {
    const n = a.length;
    const m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    return dp;
}

function splitPublicLines(text) {
    return String(text ?? '').replace(/\r\n/g, '\n').split('\n');
}

function assertLcsOpsContract(a, b, ops) {
    const dp = lcsLengthTable(a, b);
    let i = 0;
    let j = 0;
    let equalCount = 0;
    for (const op of ops) {
        assert.ok(['equal', 'delete', 'insert'].includes(op.type), `bad op type ${op.type}`);
        if (op.type === 'equal') {
            assert.equal(op.aIndex, i);
            assert.equal(op.bIndex, j);
            assert.equal(a[i], b[j], 'equal op must point at identical elements');
            equalCount += 1;
            i += 1;
            j += 1;
        } else if (op.type === 'delete') {
            assert.equal(op.aIndex, i);
            assert.equal(op.bIndex, null);
            if (j < b.length) {
                assert.ok(dp[i + 1][j] >= dp[i][j + 1], 'delete only when LCS no worse than insert');
            }
            i += 1;
        } else {
            assert.equal(op.aIndex, null);
            assert.equal(op.bIndex, j);
            if (i < a.length) {
                assert.ok(j < b.length);
                // Delete-before-insert tie-break: insert is legal ONLY when strictly better.
                assert.ok(dp[i + 1][j] < dp[i][j + 1], 'insert before delete tie-break violation');
            } else {
                assert.ok(j < b.length, 'insert must have remaining b element');
            }
            j += 1;
        }
    }
    assert.equal(i, a.length, 'ops must consume all of a');
    assert.equal(j, b.length, 'ops must consume all of b');
    assert.equal(equalCount, dp[0][0], 'equal count must equal optimal LCS length');
}

function reconstructFromLineRows(rows) {
    return rows.filter((r) => r.type !== 'del').map((r) => r.text);
}

function applyVersionDiffHunks(leftLines, diff) {
    const out = [];
    let cursor = 1; // 1-based next untouched left line
    for (const hunk of diff.hunks) {
        assert.ok(hunk.fromStart >= cursor);
        while (cursor < hunk.fromStart) {
            out.push(leftLines[cursor - 1]);
            cursor += 1;
        }
        let expectedFrom = hunk.fromStart;
        let expectedTo = hunk.toStart;
        for (const row of hunk.rows) {
            if (row.type === 'del') {
                assert.equal(row.leftLine, expectedFrom);
                assert.equal(row.rightLine, null);
                assert.equal(leftLines[expectedFrom - 1], row.text);
                expectedFrom += 1;
                cursor += 1;
            } else if (row.type === 'add') {
                assert.equal(row.leftLine, null);
                assert.equal(row.rightLine, expectedTo);
                out.push(row.text);
                expectedTo += 1;
            } else {
                out.push(row.text);
                assert.equal(row.leftLine, expectedFrom);
                assert.equal(row.rightLine, expectedTo);
                expectedFrom += 1;
                expectedTo += 1;
            }
        }
        assert.equal(expectedFrom - hunk.fromStart, hunk.fromCount);
        assert.equal(expectedTo - hunk.toStart, hunk.toCount);
    }
    while (cursor <= leftLines.length) {
        out.push(leftLines[cursor - 1]);
        cursor += 1;
    }
    return out;
}

function codeOf(fn) {
    try {
        fn();
        return null;
    } catch (error) {
        return error;
    }
}

test('lcs.mjs: empty sequences, duplicates, tie-break and pure signature', () => {
    assert.deepEqual(computeLcsOps([], []), []);
    assert.deepEqual(computeLcsOps([], ['a']), [{ type: 'insert', aIndex: null, bIndex: 0 }]);
    assert.deepEqual(computeLcsOps(['a'], []), [{ type: 'delete', aIndex: 0, bIndex: null }]);
    assert.deepEqual(computeLcsOps(['a', 'a', 'a'], ['a', 'a']), [
        { type: 'equal', aIndex: 0, bIndex: 0 },
        { type: 'equal', aIndex: 1, bIndex: 1 },
        { type: 'delete', aIndex: 2, bIndex: null },
    ]);
    // Tie-break: 'b' vs 'a' keeps 'a' via delete-before-insert (LCS('b','a') = 'b' or 'a', delete wins).
    assert.deepEqual(computeLcsOps(['b', 'a'], ['a', 'b']), [
        { type: 'delete', aIndex: 0, bIndex: null },
        { type: 'equal', aIndex: 1, bIndex: 0 },
        { type: 'insert', aIndex: null, bIndex: 1 },
    ]);
    // Unicode + emoji outside BMP as direct tokens.
    const uniOps = computeLcsOps(['ế', '🚀', '🧪'], ['🚀', 'ế', '🧪']);
    assertLcsOpsContract(['ế', '🚀', '🧪'], ['🚀', 'ế', '🧪'], uniOps);
    assert.throws(() => computeLcsOps('a', ['a']), (err) => err instanceof TypeError);
});

test('lcs.mjs: cell-budget guard refuses BEFORE allocating (50k x 50k, custom maxCells)', () => {
    const huge = new Array(50000).fill('same');
    const t0 = performance.now();
    const err = codeOf(() => computeLcsOps(huge, huge));
    const elapsed = performance.now() - t0;
    assert.ok(err instanceof RangeError, 'expected RangeError from guard');
    assert.equal(err.code, LCS_TOO_LARGE);
    assert.equal(err.leftLength, 50000);
    assert.equal(err.rightLength, 50000);
    assert.equal(err.maxCells, LCS_MAX_CELLS);
    assert.ok(elapsed < 50, `guard took ${elapsed.toFixed(2)} ms (expected < 50 ms)`);
    // Integer overflow-safe check for gigantic (n+1)*(m+1) beyond MAX_SAFE_INTEGER is also bounded.
    assert.throws(() => computeLcsOps(['a'], Array.from({ length: 5000 }, (_, i) => String(i)), { maxCells: 1000 }), (e) => e.code === LCS_TOO_LARGE);
});

test('static dependency boundary: diff-view uses lcs.mjs only, lcs.mjs has zero imports', () => {
    const viewSrc = readFileSync(new URL('../../apps/web/src/components/diff-view.mjs', import.meta.url), 'utf8');
    const histSrc = readFileSync(new URL('../../apps/web/src/domain/ide-history.mjs', import.meta.url), 'utf8');
    const lcsSrc = readFileSync(new URL('../../apps/web/src/domain/lcs.mjs', import.meta.url), 'utf8');
    assert.ok(!/ide-history/.test(viewSrc), 'diff-view.mjs must not reference/import history module');
    const viewImports = [...viewSrc.matchAll(/import\s+[^;]+from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(viewImports.includes('../domain/lcs.mjs'));
    assert.ok(viewImports.every((s) => !s.startsWith('node:')));
    const histImports = [...histSrc.matchAll(/import\s+[^;]+from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(histImports.includes('./lcs.mjs'));
    assert.ok(histImports.every((s) => !s.startsWith('node:')));
    assert.ok(!/\bimport\s/.test(lcsSrc), 'lcs.mjs must not import anything');
});

test('diff-view.mjs: 400/401 cap boundary, empty, trailing newline, CRLF, Unicode and 50k pre-cap', () => {
    assert.equal(DIFF_LINE_CAP, 400);
    const atCap = Array.from({ length: 400 }, (_, i) => `L${i}`).join('\n');
    const exact = computeLineDiff(atCap, atCap);
    assert.equal(exact.truncatedExpected, false);
    assert.equal(exact.truncatedActual, false);
    assert.equal(exact.expectedCount, 400);
    assert.equal(exact.actualCount, 400);
    assert.equal(exact.rows.length, 400);

    const over401 = `${atCap}\nEXTRA`;
    const cutBoth = computeLineDiff(over401, over401);
    assert.equal(cutBoth.truncatedExpected, true);
    assert.equal(cutBoth.truncatedActual, true);
    assert.equal(cutBoth.expectedCount, 401);
    assert.equal(cutBoth.actualCount, 401);
    assert.ok(cutBoth.rows.every((r) => r.text !== 'EXTRA'), 'row 401 must be cut before LCS');

    const cutOne = computeLineDiff(over401, 'L0');
    assert.equal(cutOne.truncatedExpected, true);
    assert.equal(cutOne.truncatedActual, false);

    // Trailing newline creates a trailing '' line element (original split semantics).
    assert.equal(computeLineDiff('a\n', 'a').expectedCount, 2);
    assert.deepEqual(computeLineDiff('a\n', 'a').rows.map((r) => [r.type, r.text]), [
        ['same', 'a'],
        ['del', ''],
    ]);
    // Lone CR is NOT normalized (only CRLF -> LF).
    assert.equal(diffVersions('a\rb', 'a\nb').leftLines, 1);
    assert.deepEqual(diffVersions('a\r\nb', 'a\nb').editedLines, { left: 0, right: 0 });

    // Empty/null inputs preserve original contract ('' splits to ['']).
    assert.deepEqual(computeLineDiff('', '').rows, [{ type: 'same', text: '' }]);
    assert.deepEqual(computeLineDiff(null, undefined).rows, [{ type: 'same', text: '' }]);

    // 50,000 lines per side is sliced to <=400 BEFORE calling LCS: fast, flags truncation.
    const fiftyK = Array.from({ length: 50000 }, (_, i) => `row${i % 17}`).join('\n');
    const t0 = performance.now();
    const huge = computeLineDiff(fiftyK, fiftyK);
    const elapsed = performance.now() - t0;
    assert.equal(huge.truncatedExpected, true);
    assert.equal(huge.truncatedActual, true);
    assert.equal(huge.expectedCount, 50000);
    assert.equal(huge.rows.length, 400);
    assert.ok(elapsed < 1500, `50k capped diff took ${elapsed.toFixed(1)} ms`);
});

test('ide-history.mjs: 2000 accepted, 2001 refused with DIFF_TOO_LARGE before allocation', () => {
    assert.equal(MAX_DIFF_LINES, 2000);
    assert.equal(HISTORY_CODES.DIFF_TOO_LARGE, 'DIFF_TOO_LARGE');
    const at2000 = Array.from({ length: 2000 }, (_, i) => `h${i}`).join('\n');
    const at2000b = Array.from({ length: 2000 }, (_, i) => (i === 1999 ? 'tail' : `h${i}`)).join('\n');
    const ok = diffVersions(at2000, at2000b);
    assert.equal(ok.leftLines, 2000);
    assert.equal(ok.rightLines, 2000);
    assert.deepEqual(ok.editedLines, { left: 1, right: 1 });

    const at2001 = `${at2000}\noverflow`;
    // Warm up JIT once so timing assertion is not measuring first-parse compile cost.
    codeOf(() => diffVersions(at2001, at2000));
    for (const [l, r, ll, rl] of [
        [at2001, at2001, 2001, 2001],
        [at2001, 'x', 2001, 1],
        ['x', at2001, 1, 2001],
    ]) {
        const t0 = performance.now();
        const err = codeOf(() => diffVersions(l, r));
        const elapsed = performance.now() - t0;
        assert.equal(err?.code, 'DIFF_TOO_LARGE');
        assert.equal(err.limit, 2000);
        assert.equal(err.leftLines, ll);
        assert.equal(err.rightLines, rl);
        assert.ok(elapsed < 50, `refusal took ${elapsed.toFixed(2)} ms (expected < 50 ms)`);
    }

    // 50,000 lines per side refused quickly as well.
    const fiftyK = Array.from({ length: 50000 }, (_, i) => `z${i}`).join('\n');
    const t50 = performance.now();
    assert.equal(codeOf(() => diffVersions(fiftyK, fiftyK))?.code, 'DIFF_TOO_LARGE');
    assert.ok(performance.now() - t50 < 50);
    // Trailing newline counts as an extra '' line at the 2000 boundary.
    const exactly2000WithTrailing = `${at2000}\n`;
    assert.equal(codeOf(() => diffVersions(exactly2000WithTrailing, at2000))?.code, 'DIFF_TOO_LARGE');
});

test('golden fixtures from pre-refactor HEAD match computeLineDiff and diffVersions byte-for-byte', () => {
    assert.ok(GOLDEN.small.length >= 60, 'at least 60 embedded HEAD small golden cases');
    assert.deepEqual(GOLDEN.tieSample, ['del', 'same', 'add']);
    for (const [index, [expected, actual, lineDiff, versionDiff]] of GOLDEN.small.entries()) {
        assert.deepEqual(computeLineDiff(expected, actual), expandLineDiff(lineDiff), `lineDiff golden #${index}`);
        assert.deepEqual(diffVersions(expected, actual), expandVersionDiff(versionDiff), `versionDiff golden #${index}`);
    }
    for (const [index, [spec, lineDiff]] of GOLDEN.big.entries()) {
        const mk = (n, mid) => Array.from({ length: n }, (_, i) => (mid && i === mid[0] ? mid[1] : `L${i}`)).join('\n');
        const e = spec.customText ? spec.customText[0] : mk(spec.expLines, spec.expMid);
        const a = spec.customText ? spec.customText[1] : mk(spec.actLines, spec.actMid);
        assert.deepEqual(computeLineDiff(e, a, spec.cap), expandLineDiff(lineDiff), `big golden #${index}`);
    }
    const lines2000 = Array.from({ length: 2000 }, (_, i) => `H${i}`).join('\n');
    const lines2000b = Array.from({ length: 2000 }, (_, i) => (i === 500 ? 'CHANGED' : `H${i}`)).join('\n');
    const pairs = [
        [lines2000, lines2000],
        [lines2000, lines2000b],
    ];
    for (const [i, [l, r]] of pairs.entries()) {
        const got = diffVersions(l, r);
        const want = GOLDEN.hist2000[i];
        assert.equal(got.identical, want.identical);
        assert.equal(got.leftLines, want.leftLines);
        assert.equal(got.rightLines, want.rightLines);
        assert.deepEqual(got.editedLines, want.editedLines);
        assert.deepEqual(got.added, want.added);
        assert.deepEqual(got.removed, want.removed);
        assert.equal(got.hunks.length, want.hunkCount);
    }
});

test('cross-module agreement: computeLineDiff, diffVersions and computeLcsOps share one edit script', () => {
    const samples = [
        ['', ''],
        ['\n', ''],
        ['a\r\nb\n', 'a\nb\nx\n'],
        ['b\na\nb', 'a\nb\na'],
        ['ế\n🚀\n🧪', '🧪\n🚀\nế'],
        ['1\n2\n3\n4', '0\n2\n4\n5'],
    ];
    for (const [left, right] of samples) {
        const view = computeLineDiff(left, right);
        const hist = diffVersions(left, right);
        const ops = computeLcsOps(splitPublicLines(left), splitPublicLines(right));
        const viewScript = view.rows.map((r) => [r.type, r.text]);
        const histFlat = hist.hunks.flatMap((h) => h.rows.map((r) => [r.type, r.text]));
        // hist omits 'same' rows in hunks; reconstruct full sequence from hunks + gaps instead:
        const opsScript = ops.map((op) => [VIEW_TYPE_TO_LCS_REVERSE[op.type], op.type === 'insert' ? right.replace(/\r\n/g, '\n').split('\n')[op.bIndex] : left.replace(/\r\n/g, '\n').split('\n')[op.aIndex]]);
        assert.deepEqual(viewScript, opsScript);
        const a = splitPublicLines(left);
        const b = splitPublicLines(right);
        assertLcsOpsContract(a, b, ops);
        // Non-equal view rows must match non-same hunk rows exactly.
        assert.deepEqual(view.rows.filter((r) => r.type !== 'same').map((r) => [r.type, r.text]), histFlat.map(([t, x]) => [t, x]));
        assert.deepEqual(applyVersionDiffHunks(a, hist), b);
    }
});

const VIEW_TYPE_TO_LCS_REVERSE = { equal: 'same', delete: 'del', insert: 'add' };

test('differential fuzz: 400 seeded pairs satisfy LCS optimality, reconstruction and tie-break', () => {
    let state = 0x1f2e3d4c;
    const rand = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
    const vocab = ['a', 'b', 'c', '', 'ế', '🚀', 'x', 'line dài'];
    for (let iter = 0; iter < 400; iter += 1) {
        const make = () => {
            const len = Math.floor(rand() * 34);
            const arr = Array.from({ length: len }, () => vocab[Math.floor(rand() * vocab.length)]);
            // Randomly splice a prefix of the other side to create real common subsequence structure.
            if (iter % 2 === 1 && arr.length > 3) {
                arr.splice(1, 2, 'a', 'b');
            }
            let text = arr.join(rand() < 0.3 ? '\r\n' : '\n');
            if (rand() < 0.3) text += '\n';
            return text;
        };
        const left = make();
        const right = make();
        const a = splitPublicLines(left);
        const b = splitPublicLines(right);

        const ops = computeLcsOps(a, b);
        assertLcsOpsContract(a, b, ops);

        const view = computeLineDiff(left, right);
        assert.equal(view.truncatedExpected, false);
        assert.equal(view.truncatedActual, false);
        assert.deepEqual(reconstructFromLineRows(view.rows), b);
        assert.deepEqual(
            view.rows.map((r) => [HEAD_OP_CHAR[VIEW_TYPE_TO_LCS[r.type]], r.text]),
            ops.map((op) => [
                HEAD_OP_CHAR[op.type],
                op.type === 'insert' ? b[op.bIndex] : a[op.aIndex],
            ]),
            `fuzz #${iter}: computeLineDiff script differs from computeLcsOps`,
        );

        const hist = diffVersions(left, right);
        assert.deepEqual(applyVersionDiffHunks(a, hist), b);
        assert.equal(a.length - hist.removed.length, lcsLengthTable(a, b)[0][0], `fuzz #${iter}: LCS length mismatch`);
        assert.equal(hist.removed.length, view.rows.filter((r) => r.type === 'del').length);
        assert.equal(hist.added.length, view.rows.filter((r) => r.type === 'add').length);
    }
});
