;; Calma le maiuscole — filtro «incoming» (solo per mostrare).
;; Se il testo ha almeno 8 lettere ASCII e almeno il 70% di esse è maiuscolo, le lettere A–Z diventano a–z.
;; Gli altri byte (anche quelli dei caratteri accentati ed emoji, tutti ≥ 0x80) restano identici.
(module
  (memory (export "memory") 1 1)
  (func (export "input_ptr") (result i32) (i32.const 1024))
  (func (export "input_cap") (result i32) (i32.const 8192))
  (func (export "output_ptr") (result i32) (i32.const 16384))
  (func (export "output_cap") (result i32) (i32.const 32768))

  (func (export "handle") (param $hook i32) (param $len i32) (result i32)
    (local $i i32) (local $c i32) (local $letters i32) (local $upper i32)
    (if (i32.ne (local.get $hook) (i32.const 1)) (then (return (i32.const -1))))
    ;; Primo passaggio: conta lettere e maiuscole.
    (block $counted
      (loop $count
        (br_if $counted (i32.ge_u (local.get $i) (local.get $len)))
        (local.set $c (i32.load8_u (i32.add (i32.const 1024) (local.get $i))))
        (if (i32.lt_u (i32.sub (local.get $c) (i32.const 65)) (i32.const 26))
          (then
            (local.set $letters (i32.add (local.get $letters) (i32.const 1)))
            (local.set $upper (i32.add (local.get $upper) (i32.const 1)))))
        (if (i32.lt_u (i32.sub (local.get $c) (i32.const 97)) (i32.const 26))
          (then (local.set $letters (i32.add (local.get $letters) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $count)))
    ;; Troppo poche lettere, o non abbastanza urlate: lascia com'è.
    (if (i32.lt_u (local.get $letters) (i32.const 8)) (then (return (i32.const -1))))
    (if (i32.lt_u (i32.mul (local.get $upper) (i32.const 100)) (i32.mul (local.get $letters) (i32.const 70)))
      (then (return (i32.const -1))))
    ;; Secondo passaggio: copia abbassando le maiuscole.
    (local.set $i (i32.const 0))
    (block $copied
      (loop $copy
        (br_if $copied (i32.ge_u (local.get $i) (local.get $len)))
        (local.set $c (i32.load8_u (i32.add (i32.const 1024) (local.get $i))))
        (if (i32.lt_u (i32.sub (local.get $c) (i32.const 65)) (i32.const 26))
          (then (local.set $c (i32.add (local.get $c) (i32.const 32)))))
        (i32.store8 (i32.add (i32.const 16384) (local.get $i)) (local.get $c))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $copy)))
    (local.get $len))
)
