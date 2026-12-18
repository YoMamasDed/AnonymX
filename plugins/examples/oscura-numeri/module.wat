;; Oscura numeri lunghi — filtro «outgoing».
;; Ogni sequenza di almeno 7 cifre ASCII CONSECUTIVE (senza spazi né trattini in mezzo) diventa una fila di «•» (U+2022, 3 byte UTF-8), una per cifra.
;; Le cifre sono byte ASCII, che in UTF-8 non compaiono mai dentro caratteri più lunghi: il resto del
;; testo si copia byte per byte senza rischio di spezzare nulla.
;;
;; Interfaccia dei plugin AnonymX (ABI v1): vedi docs/PLUGIN.md.
(module
  ;; Una pagina da 64 KiB, e non una di più (massimo dichiarato).
  (memory (export "memory") 1 1)

  ;; Ingresso a 1024 (fino a 8192 byte), uscita a 16384 (fino a 32768 byte): nel caso peggiore
  ;; 8192 cifre diventano 24576 byte.
  (func (export "input_ptr") (result i32) (i32.const 1024))
  (func (export "input_cap") (result i32) (i32.const 8192))
  (func (export "output_ptr") (result i32) (i32.const 16384))
  (func (export "output_cap") (result i32) (i32.const 32768))

  (func $isdigit (param $c i32) (result i32)
    (i32.lt_u (i32.sub (local.get $c) (i32.const 48)) (i32.const 10)))

  (func (export "handle") (param $hook i32) (param $len i32) (result i32)
    (local $i i32) (local $j i32) (local $o i32) (local $c i32) (local $run i32) (local $k i32) (local $changed i32)
    ;; Solo il testo in uscita (hook 0). Per altro: «lascia com'è».
    (if (i32.ne (local.get $hook) (i32.const 0)) (then (return (i32.const -1))))
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $i) (local.get $len)))
        (local.set $c (i32.load8_u (i32.add (i32.const 1024) (local.get $i))))
        (if (call $isdigit (local.get $c))
          (then
            ;; Misura la sequenza di cifre che comincia qui.
            (local.set $j (local.get $i))
            (block $endrun
              (loop $scan
                (br_if $endrun (i32.ge_u (local.get $j) (local.get $len)))
                (br_if $endrun (i32.eqz (call $isdigit (i32.load8_u (i32.add (i32.const 1024) (local.get $j))))))
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $scan)))
            (local.set $run (i32.sub (local.get $j) (local.get $i)))
            (if (i32.ge_u (local.get $run) (i32.const 7))
              (then
                (local.set $changed (i32.const 1))
                (local.set $k (i32.const 0))
                (loop $dots
                  (i32.store8 (i32.add (i32.const 16384) (local.get $o)) (i32.const 0xE2))
                  (i32.store8 (i32.add (i32.const 16385) (local.get $o)) (i32.const 0x80))
                  (i32.store8 (i32.add (i32.const 16386) (local.get $o)) (i32.const 0xA2))
                  (local.set $o (i32.add (local.get $o) (i32.const 3)))
                  (local.set $k (i32.add (local.get $k) (i32.const 1)))
                  (br_if $dots (i32.lt_u (local.get $k) (local.get $run)))))
              (else
                (local.set $k (i32.const 0))
                (loop $copy
                  (i32.store8
                    (i32.add (i32.const 16384) (local.get $o))
                    (i32.load8_u (i32.add (i32.const 1024) (i32.add (local.get $i) (local.get $k)))))
                  (local.set $o (i32.add (local.get $o) (i32.const 1)))
                  (local.set $k (i32.add (local.get $k) (i32.const 1)))
                  (br_if $copy (i32.lt_u (local.get $k) (local.get $run))))))
            (local.set $i (local.get $j)))
          (else
            (i32.store8 (i32.add (i32.const 16384) (local.get $o)) (local.get $c))
            (local.set $o (i32.add (local.get $o) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))))
        (br $next)))
    ;; Niente da oscurare: «lascia com'è».
    (if (i32.eqz (local.get $changed)) (then (return (i32.const -1))))
    (local.get $o))
)
