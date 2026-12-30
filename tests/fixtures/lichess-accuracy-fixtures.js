// Captured real Lichess completed game exports for offline Accuracy/ACPL parity tests.
// Sources: lichess.org/game/export/{id} and /api/games/user/{foodteacher,bunkerman}

export const LICHESS_JSON_FIXTURES = {
  "P7jkl96z": {
    "id": "P7jkl96z",
    "status": "resign",
    "winner": "black",
    "moves": "e4 c6 d3 d5 Nd2 dxe4 dxe4 e5 Ngf3 Bg4 h3 Bxf3 Qxf3 Nf6 Nc4 Nbd7 Bg5 Be7 O-O-O Qc7 Qf5 O-O-O Rxd7 Rxd7 Nxe5 g6 Qf4 Nh5 Qg4 Qxe5 f4 Qxe4 Bd3 Qe3+ Kb1 Bxg5 fxg5 Qe6",
    "players": {
      "white": {
        "user": {
          "name": "FoodTeacher"
        },
        "analysis": {
          "inaccuracy": 1,
          "mistake": 0,
          "blunder": 2,
          "acpl": 43,
          "accuracy": 76
        }
      },
      "black": {
        "user": {
          "name": "bunkerman"
        },
        "analysis": {
          "inaccuracy": 1,
          "mistake": 0,
          "blunder": 0,
          "acpl": 19,
          "accuracy": 95
        }
      }
    },
    "analysis": [
      {
        "eval": 15
      },
      {
        "eval": 26
      },
      {
        "eval": 10
      },
      {
        "eval": 25
      },
      {
        "eval": 0
      },
      {
        "eval": 31
      },
      {
        "eval": 35
      },
      {
        "eval": 48
      },
      {
        "eval": 31
      },
      {
        "eval": 72
      },
      {
        "eval": 69
      },
      {
        "eval": 74
      },
      {
        "eval": 73
      },
      {
        "eval": 94
      },
      {
        "eval": 95
      },
      {
        "eval": 86
      },
      {
        "eval": 69
      },
      {
        "eval": 112
      },
      {
        "eval": 108
      },
      {
        "eval": 117
      },
      {
        "eval": 30,
        "best": "c4e3",
        "variation": "Ne3 h6 Bh4 b5 Be2 g6 Rd2 Rd8 Rhd1 h5 Bg5 a5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Ne3 was best."
        }
      },
      {
        "eval": 96,
        "best": "a8d8",
        "variation": "Rd8 Bd2 O-O Bd3 Rfe8 Kb1 Bf8 h4 Nc5 Ba5 b6 Bc3",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rd8 was best."
        }
      },
      {
        "eval": -160,
        "best": "g5f6",
        "variation": "Bxf6 gxf6",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Bxf6 was best."
        }
      },
      {
        "eval": -184
      },
      {
        "eval": -408,
        "best": "g5d2",
        "variation": "Bd2 g6 Qxe5 b5 Ba5 Qb7 Nd2 Re8 Bd3 Bb4 Qxf6 Bxa5",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Bd2 was best."
        }
      },
      {
        "eval": -411
      },
      {
        "eval": -477
      },
      {
        "eval": -475
      },
      {
        "eval": -509
      },
      {
        "eval": -516
      },
      {
        "eval": -576
      },
      {
        "eval": -517
      },
      {
        "eval": -524
      },
      {
        "eval": -530
      },
      {
        "eval": -525
      },
      {
        "eval": -517
      },
      {
        "eval": -521
      },
      {
        "eval": -492
      }
    ]
  },
  "DUt9iPVq": {
    "id": "DUt9iPVq",
    "status": "outoftime",
    "winner": "black",
    "moves": "e4 b6 d3 Bb7 Nf3 Nf6 g3 d6 Bg2 Nfd7 O-O e5 c3 Be7 Be3 O-O Nbd2 h6 h3 Nc6 Kh2 Na5 Qc2 c5 Ng1 Nc6 Ne2 Bf6 f4 exf4 Nxf4 Nce5 Nf3 Nxf3+ Rxf3 Bg5 Qd2 Ba6 Raf1 Ne5 R3f2 Bxf4 Bxf4 Nxd3 Rf3 Ne5 Bxe5 dxe5 R1f2 Qxd2 Rxd2 Bb7 Rff2 Rfe8 Rd7 Bc6 Rc7 Rac8 Rxa7 Rf8 Rd2 Bb5 Rd6 Be2 Rxb6 c4 Kg1 Bd3 Kf2 Rfe8 Ke3 Re6 Bf3 Rxb6 g4 Rxb2",
    "players": {
      "white": {
        "user": {
          "name": "FoodTeacher"
        },
        "analysis": {
          "inaccuracy": 4,
          "mistake": 0,
          "blunder": 2,
          "acpl": 57,
          "accuracy": 65
        }
      },
      "black": {
        "user": {
          "name": "Tess_Ale"
        },
        "analysis": {
          "inaccuracy": 8,
          "mistake": 2,
          "blunder": 1,
          "acpl": 41,
          "accuracy": 86
        }
      }
    },
    "analysis": [
      {
        "eval": 18
      },
      {
        "eval": 93,
        "best": "e7e5",
        "variation": "e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 Re1 Nd6 Nxe5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. e5 was best."
        }
      },
      {
        "eval": 12,
        "best": "d2d4",
        "variation": "d4 Bb7 Bd3 d6 c4 g6 Nc3 Bg7 Nf3 Nd7",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. d4 was best."
        }
      },
      {
        "eval": 17
      },
      {
        "eval": 15
      },
      {
        "eval": 63
      },
      {
        "eval": 9
      },
      {
        "eval": 5
      },
      {
        "eval": 5
      },
      {
        "eval": 76,
        "best": "g7g6",
        "variation": "g6 O-O c5 a4 Bg7 Re1 O-O c3 a6 Na3",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. g6 was best."
        }
      },
      {
        "eval": 78
      },
      {
        "eval": 84
      },
      {
        "eval": 49
      },
      {
        "eval": 58
      },
      {
        "eval": 42
      },
      {
        "eval": 45
      },
      {
        "eval": 39
      },
      {
        "eval": 48
      },
      {
        "eval": 36
      },
      {
        "eval": 66
      },
      {
        "eval": 61
      },
      {
        "eval": 100
      },
      {
        "eval": 36,
        "best": "b2b4",
        "variation": "b4 Nc6 Qb3 Qc8 a3 a5 d4 Bd8 b5 a4 Qc2 Ne7",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. b4 was best."
        }
      },
      {
        "eval": 33
      },
      {
        "eval": 1
      },
      {
        "eval": 0
      },
      {
        "eval": 3
      },
      {
        "eval": 41
      },
      {
        "eval": 18
      },
      {
        "eval": 82,
        "best": "b6b5",
        "variation": "b5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. b5 was best."
        }
      },
      {
        "eval": 45
      },
      {
        "eval": 60
      },
      {
        "eval": 13
      },
      {
        "eval": 14
      },
      {
        "eval": 3
      },
      {
        "eval": 19
      },
      {
        "eval": -14
      },
      {
        "eval": 45,
        "best": "c5c4",
        "variation": "c4 Rff1 cxd3 Qxd3 Re8 Rae1 Nc5 Bxc5 dxc5 Nd5 Bxd5 exd5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. c4 was best."
        }
      },
      {
        "eval": 25
      },
      {
        "eval": 28
      },
      {
        "eval": 27
      },
      {
        "eval": 126,
        "best": "d8d7",
        "variation": "Qd7 b3 Rae8 c4 Bb7 d4 cxd4 Qxd4 Bc6 a4 Qb7 Bc1",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Qd7 was best."
        }
      },
      {
        "eval": -196,
        "best": "g3f4",
        "variation": "gxf4 Nxd3",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. gxf4 was best."
        }
      },
      {
        "eval": -199
      },
      {
        "eval": -328,
        "best": "f4h6",
        "variation": "Bxh6 Ne5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Bxh6 was best."
        }
      },
      {
        "eval": -214,
        "best": "d3f4",
        "variation": "Nxf4 Rxf4 Bxf1 Bxf1 Qe7 Bc4 Kh7 Rh4 Rae8 Rh5 Qc7 Rd5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Nxf4 was best."
        }
      },
      {
        "eval": -223
      },
      {
        "eval": -223
      },
      {
        "eval": -220
      },
      {
        "eval": -219
      },
      {
        "eval": -227
      },
      {
        "eval": -142,
        "best": "f8d8",
        "variation": "Rfd8 Rff2 Kf8 h4 Ke7 a3 Bc4 g4 Rh8 Bf1 Be6 Bb5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rfd8 was best."
        }
      },
      {
        "eval": -216,
        "best": "f3d3",
        "variation": "Rfd3 Rfc8",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rfd3 was best."
        }
      },
      {
        "eval": -31,
        "best": "f8d8",
        "variation": "Rfd8 h4 Kf8 g4 Ke7 a3 Rg8 Rd1 Rad8 Rfd2 b5 Rxd8",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Rfd8 was best."
        }
      },
      {
        "eval": -25
      },
      {
        "eval": 0
      },
      {
        "eval": 0
      },
      {
        "eval": 17
      },
      {
        "eval": -11
      },
      {
        "eval": -1
      },
      {
        "eval": -28
      },
      {
        "eval": 0
      },
      {
        "eval": -3
      },
      {
        "eval": 28
      },
      {
        "eval": 0
      },
      {
        "eval": 112,
        "best": "c8d8",
        "variation": "Rcd8 Rab7 Kh7 a4 Rd2 Kg1 Rfd8 Rxf7 Rd1+ Kh2 R8d2 Rbb7",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Rcd8 was best."
        }
      },
      {
        "eval": 102
      },
      {
        "eval": 163,
        "best": "c8d8",
        "variation": "Rcd8 Ra5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rcd8 was best."
        }
      },
      {
        "eval": 162
      },
      {
        "eval": 219
      },
      {
        "eval": 192
      },
      {
        "eval": 404,
        "best": "e8d8",
        "variation": "Red8",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Red8 was best."
        }
      },
      {
        "eval": -541,
        "best": "b6e6",
        "variation": "Rxe6 fxe6 b4 cxb3 Kxd3 Rd8+ Ke2 Rc8 axb3 Rxc3 Bf1 Rxb3",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Rxe6 was best."
        }
      },
      {
        "eval": -539
      },
      {
        "eval": -602
      },
      {
        "eval": -579
      }
    ]
  },
  "7ISyAVxc": {
    "id": "7ISyAVxc",
    "status": "resign",
    "winner": "black",
    "moves": "d4 d5 e4 dxe4 f3 exf3 Nxf3 Nf6 Bc4 Bg4 Bxf7+ Kxf7 Ne5+ Kg8 Nxg4 Nc6 c3 e5 O-O Be7 Qb3+ Nd5 c4 Nb6 Nc3 Qxd4+ Nf2 Qxc4 Qc2 Nd4 Qe4 Rf8 Be3 Bc5 Kh1 Bd6 Qg4 Qf7 Bh6 Qg6 Qxg6 hxg6 Be3 e4 h3 Nf5 Ng4 Ng3+ Kg1 Nxf1 Rxf1 Rxf1+ Kxf1 Kh7 Nxe4 Rf8+ Ke2 Re8 Ng5+ Kg8 Kd3 Nd5 Bd4 Nf4+ Kc4 Ne6 Nf3 Nxd4 Kxd4 Rf8 a3 Rf4+ Kd3 b6 Nd4 Rf1 Nc6 a5 Nd4 Rg1 Ne3 Bf4 Nd5 Bd6 Ne3 Rb1 Kc2 Rg1 Nf3 Rh1 Ng4 Bf4 Nf2 Rc1+ Kb3 Rc6 Nd3 Bg3 h4 Rd6 Nc1 Re6 Kc2 Re4 Nd3 Re2+ Kc3 Rxg2 Kc4 Bd6 Ng5 Rg4+ Kd5 Rxh4 Kc6 Rh5 Ne6 Rh3 Ndf4 Bxf4 Nxf4 Rb3 Kxc7 g5 Nd5 b5 Kc6 Rxb2 Nc3 b4 axb4 axb4 Ne4",
    "players": {
      "white": {
        "user": {
          "name": "Ivan-1979_41"
        },
        "analysis": {
          "inaccuracy": 1,
          "mistake": 2,
          "blunder": 8,
          "acpl": 95,
          "accuracy": 63
        }
      },
      "black": {
        "user": {
          "name": "bunkerman"
        },
        "analysis": {
          "inaccuracy": 2,
          "mistake": 1,
          "blunder": 8,
          "acpl": 80,
          "accuracy": 67
        }
      }
    },
    "analysis": [
      {
        "eval": 15
      },
      {
        "eval": 27
      },
      {
        "eval": -64,
        "best": "c2c4",
        "variation": "c4 dxc4 Nf3 Nf6 e3 c5 Bxc4 e6 O-O a6",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. c4 was best."
        }
      },
      {
        "eval": -52
      },
      {
        "eval": -88
      },
      {
        "eval": -76
      },
      {
        "eval": -66
      },
      {
        "eval": -45
      },
      {
        "eval": -56
      },
      {
        "eval": 53,
        "best": "c8f5",
        "variation": "Bf5 Nc3 e6 d5 Bb4 O-O O-O dxe6 Bxe6 Bxe6",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Bf5 was best."
        }
      },
      {
        "eval": 43
      },
      {
        "eval": 36
      },
      {
        "eval": 35
      },
      {
        "eval": 52
      },
      {
        "eval": 61
      },
      {
        "eval": 102
      },
      {
        "eval": 111
      },
      {
        "eval": 328,
        "best": "d8d7",
        "variation": "Qd7 Qb3+ Nd5 Ne3 Rd8 Nxd5 Qxd5 Bf4 e5 Bxe5 Nxe5 dxe5",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Qd7 was best."
        }
      },
      {
        "eval": 291
      },
      {
        "eval": 712,
        "best": "h7h5",
        "variation": "h5 Nxf6+ gxf6 Qb3+ Kg7 Qxb7 Qe8 Qxc7+ Kg6 Nd2 Qc8 Qxc8",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. h5 was best."
        }
      },
      {
        "eval": 722
      },
      {
        "eval": 730
      },
      {
        "eval": 0,
        "best": "g4e3",
        "variation": "Ne3 Na5 Qxd5+ Qxd5 Nxd5 Bd8 Re1 Nc6 dxe5 h6 Nd2 Bh4",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Ne3 was best."
        }
      },
      {
        "eval": 493,
        "best": "c6d4",
        "variation": "Nxd4 Qxb7 Rb8 Qxa7 Nb6 Nc3 Nc6 Qa6 Nb4 Qa7",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Nxd4 was best."
        }
      },
      {
        "eval": -18,
        "best": "c4c5",
        "variation": "c5+ Nd5 Nc3 Nxd4 Qxd5+ Qxd5 Nxd5 Bxc5 Kh1 Rd8 Nc3 Nc2",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. c5+ was best."
        }
      },
      {
        "eval": -15
      },
      {
        "eval": -234,
        "best": "g4e3",
        "variation": "Ne3 Bc5 Na4 Nxa4 Qxb7 Nb6 Qxc6 Qxc4 Qf3 Qe6 Kh1 Rf8",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Ne3 was best."
        }
      },
      {
        "eval": -219
      },
      {
        "eval": -248
      },
      {
        "eval": -167,
        "best": "e7c5",
        "variation": "Bc5 Qb1 Rf8 Ne4 Bd4 Bd2 h6 Kh1 Nd5 Nd3 Rxf1+ Qxf1",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Bc5 was best."
        }
      },
      {
        "eval": -156
      },
      {
        "eval": -60,
        "best": "d4c6",
        "variation": "Nc6 Be3 Rf8 h3 Qxe4 Nfxe4 h6 Bc5 Kh7 Bxe7 Nxe7 Nc5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Nc6 was best."
        }
      },
      {
        "eval": -234,
        "best": "e4e5",
        "variation": "Qxe5 Bd6 Qe4 Bc5 Bd2 Nf5 Qe1 h6 Kh1 Kh7 Rc1 Qh4",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Qxe5 was best."
        }
      },
      {
        "eval": 0,
        "best": "d4f5",
        "variation": "Nf5 Bxb6 Qxe4 Ncxe4 axb6 Nd3 Nd6 Rfe1 Nxe4 Rxe4 h5 Nxe5",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Nf5 was best."
        }
      },
      {
        "eval": -20
      },
      {
        "eval": -31
      },
      {
        "eval": -556,
        "best": "a1c1",
        "variation": "Rac1 Nc6 Qb1 h6 Nfe4 Rxf1+ Rxf1 Be7 h3 Nd7 a3 a6",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Rac1 was best."
        }
      },
      {
        "eval": -64,
        "best": "d4c2",
        "variation": "Nc2 Qh3 Nxa1 Rxa1 h6 a4 Qf7 Nce4 Qf5 Qg3 Kh7 a5",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Nc2 was best."
        }
      },
      {
        "eval": -355,
        "best": "g4e4",
        "variation": "Qe4 Qg6 Qxb7 h6 Nfe4 Kh7 Rxf8 Rxf8 Bg1 Ne6 Qc6 Nf4",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Qe4 was best."
        }
      },
      {
        "eval": -366
      },
      {
        "eval": -338
      },
      {
        "eval": -342
      },
      {
        "eval": -566,
        "best": "h6g5",
        "variation": "Bg5 Kf7 Nce4 Nd5 Rac1 Ke6 Rfd1 Rf5 Bd2 a6 g3 b6",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Bg5 was best."
        }
      },
      {
        "eval": 307,
        "best": "d4c2",
        "variation": "Nc2 Bxb6 Nxa1 Bxa7 Nc2 Rc1 Nd4 Nce4 Rh5 g3 Rhf5 Kg2",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Nc2 was best."
        }
      },
      {
        "eval": -560,
        "best": "e3d4",
        "variation": "Bxd4 Rxh2+ Kg1 Rh4 Nh3 Re8 Rfe1 g5 Bf2 Rg4 Nd1 Nc4",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Bxd4 was best."
        }
      },
      {
        "eval": -572
      },
      {
        "eval": -659
      },
      {
        "eval": -646
      },
      {
        "eval": -669
      },
      {
        "eval": -638
      },
      {
        "eval": -640
      },
      {
        "eval": -630
      },
      {
        "eval": -602
      },
      {
        "eval": -607
      },
      {
        "eval": -598
      },
      {
        "eval": -593
      },
      {
        "eval": -588
      },
      {
        "eval": 98,
        "best": "d6e7",
        "variation": "Be7 Kd3 Rf5 Bxb6 axb6 Nd2 Rf8 Ne5 Bf6 Nd7",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Be7 was best."
        }
      },
      {
        "eval": -632,
        "best": "e4f6",
        "variation": "Nef6+ gxf6 Nxf6+ Kh8 Nxe8 Be5 Kd3 Bxb2 Nxc7 Nc8 Ne6 Bf6",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Nef6+ was best."
        }
      },
      {
        "eval": -623
      },
      {
        "eval": -619
      },
      {
        "eval": -622
      },
      {
        "eval": -661
      },
      {
        "eval": -666
      },
      {
        "eval": -669
      },
      {
        "eval": -588
      },
      {
        "eval": -638
      },
      {
        "eval": -630
      },
      {
        "eval": -700
      },
      {
        "eval": -597
      },
      {
        "eval": -611
      },
      {
        "eval": -594
      },
      {
        "eval": -601
      },
      {
        "eval": -585
      },
      {
        "eval": -599
      },
      {
        "eval": -590
      },
      {
        "eval": -650
      },
      {
        "eval": -589
      },
      {
        "eval": -637
      },
      {
        "eval": -629
      },
      {
        "eval": -646
      },
      {
        "eval": -645
      },
      {
        "eval": -626
      },
      {
        "eval": -636
      },
      {
        "eval": -643
      },
      {
        "eval": -588
      },
      {
        "eval": -602
      },
      {
        "eval": 0,
        "best": "b1e1",
        "variation": "Re1 Nc4 Bc5 Nb5 Re2+ Kb3 Rxg2 Nxc7 Rg3+ Ka4 Bg1 b4",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Re1 was best."
        }
      },
      {
        "eval": -589,
        "best": "c2d3",
        "variation": "Kd3",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Kd3 was best."
        }
      },
      {
        "eval": -589
      },
      {
        "eval": -623
      },
      {
        "eval": -599
      },
      {
        "eval": -618
      },
      {
        "eval": -619
      },
      {
        "eval": -619
      },
      {
        "eval": -613
      },
      {
        "eval": -608
      },
      {
        "eval": -599
      },
      {
        "eval": -698
      },
      {
        "eval": -676
      },
      {
        "eval": -702
      },
      {
        "eval": -686
      },
      {
        "eval": -694
      },
      {
        "eval": -707
      },
      {
        "eval": -729
      },
      {
        "eval": -719
      },
      {
        "eval": -724
      },
      {
        "eval": -700
      },
      {
        "eval": -750
      },
      {
        "eval": -692
      },
      {
        "eval": -731
      },
      {
        "eval": -731
      },
      {
        "eval": -732
      },
      {
        "eval": -740
      },
      {
        "eval": -764
      },
      {
        "eval": -739
      },
      {
        "eval": -777
      },
      {
        "eval": -744
      },
      {
        "eval": -826
      },
      {
        "eval": -776
      },
      {
        "eval": -766
      },
      {
        "eval": -738
      },
      {
        "eval": -757
      },
      {
        "eval": -811
      },
      {
        "eval": -854
      },
      {
        "eval": -822
      },
      {
        "eval": -810
      },
      {
        "eval": -789
      },
      {
        "eval": -948
      },
      {
        "eval": -927
      },
      {
        "eval": -978
      },
      {
        "eval": -922
      },
      {
        "eval": -1217
      }
    ]
  },
  "bZc4825l": {
    "id": "bZc4825l",
    "status": "mate",
    "winner": "white",
    "moves": "e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Bc5 Nb3 Bb6 Nc3 d6 Nd5 Nge7 Nxb6 axb6 Bd3 Be6 Bg5 h6 Bh4 Qd7 O-O O-O-O Bb5 g5 Bg3 h5 f3 h4 Bf2 h3 g3 f5 Nd4 fxe4 a4 exf3 a5 bxa5 Rxa5 Nxa5 Bxd7+ Bxd7 Qa1 Nac6 Qa8+ Nb8 Nxf3 g4 Nd4 Nc6 Nb5 Rde8 Na7+ Nxa7 Bxa7 Kd8 Qxb8+ Bc8 Bd4 Rh5 Bc3 Rd5 Rf7 Rc5 Bf6+ Re7 Bxe7+ Ke8 Rh7 Rxc2 Qxc8#",
    "players": {
      "white": {
        "user": {
          "name": "Nermax"
        },
        "analysis": {
          "inaccuracy": 3,
          "mistake": 0,
          "blunder": 2,
          "acpl": 37,
          "accuracy": 90
        }
      },
      "black": {
        "user": {
          "name": "bunkerman"
        },
        "analysis": {
          "inaccuracy": 6,
          "mistake": 5,
          "blunder": 1,
          "acpl": 67,
          "accuracy": 81
        }
      }
    },
    "analysis": [
      {
        "eval": 18
      },
      {
        "eval": 22
      },
      {
        "eval": 18
      },
      {
        "eval": 22
      },
      {
        "eval": 7
      },
      {
        "eval": 4
      },
      {
        "eval": 6
      },
      {
        "eval": 22
      },
      {
        "eval": 21
      },
      {
        "eval": 18
      },
      {
        "eval": 13
      },
      {
        "eval": 17
      },
      {
        "eval": -23
      },
      {
        "eval": 17
      },
      {
        "eval": 13
      },
      {
        "eval": -2
      },
      {
        "eval": -2
      },
      {
        "eval": 22
      },
      {
        "eval": -9
      },
      {
        "eval": -2
      },
      {
        "eval": -51
      },
      {
        "eval": 22,
        "best": "g7g5",
        "variation": "g5 Bg3 Ng6 Bb5 h5 f3 h4 Bf2 h3 g3 Qf6 O-O",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. g5 was best."
        }
      },
      {
        "eval": 10
      },
      {
        "eval": 35
      },
      {
        "eval": 20
      },
      {
        "eval": 25
      },
      {
        "eval": 20
      },
      {
        "eval": 19
      },
      {
        "eval": 20
      },
      {
        "eval": 19
      },
      {
        "eval": -37,
        "best": "g3e1",
        "variation": "Be1 Kb8 Nd4 d5 e5 Qc8 a4 Nxd4 Qxd4 c5 Qd3 c4",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Be1 was best."
        }
      },
      {
        "eval": 88,
        "best": "g5g4",
        "variation": "g4 fxg4 Bxg4 Qd3 h3 g3 d5 exd5 Nxd5 Rae1 Kb8 Nd4",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. g4 was best."
        }
      },
      {
        "eval": 45
      },
      {
        "eval": 200,
        "best": "d6d5",
        "variation": "d5 Bd4 Qe8 e5 Nf5 a4 Qe7 Bxc6 bxc6 a5 Kb7 axb6",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. d5 was best."
        }
      },
      {
        "eval": 204
      },
      {
        "eval": 217
      },
      {
        "eval": 189
      },
      {
        "eval": 396,
        "best": "e7f5",
        "variation": "Nf5 a5 e3 axb6 exf2+ Kxf2 cxb6 Ra8+ Kc7 Bxc6 Qf7 Rxd8",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Nf5 was best."
        }
      },
      {
        "eval": 385
      },
      {
        "eval": 464
      },
      {
        "eval": 173,
        "best": "f1e1",
        "variation": "Re1 Bd5 c4 Bxc4 Bxc4 Nxd4 Qxd4 c5 Qd2 Nc6 Qxg5 Kb8",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Re1 was best."
        }
      },
      {
        "eval": 184
      },
      {
        "eval": 162
      },
      {
        "eval": 157
      },
      {
        "eval": 145
      },
      {
        "eval": 216,
        "best": "e7c6",
        "variation": "Nec6 b4 Nc4 Qa8+ Nb8 Ra1 Bc6 Nxc6 bxc6 b5 cxb5 Ra7",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Nec6 was best."
        }
      },
      {
        "eval": 205
      },
      {
        "eval": 179
      },
      {
        "eval": 0,
        "best": "f1a1",
        "variation": "Ra1 Bc6 Nxc6 Nxc6 b4 Rh7 b5 Ne5 Ba7 Nd7 Bd4 Nb6",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Ra1 was best."
        }
      },
      {
        "eval": 0
      },
      {
        "eval": 0
      },
      {
        "eval": 106,
        "best": "c7c5",
        "variation": "c5 Nb3 Bb5 Re1 Nd5 Qa1 Nb4 Qd1 N8c6 Qxg4+ Kb8 Qe4",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. c5 was best."
        }
      },
      {
        "eval": 90
      },
      {
        "eval": 432,
        "best": "d7e6",
        "variation": "Be6 b3 Rhf8 Ba7 Rxf1+ Kxf1 Bd5 Bxb8 Nxb8 Qa4 Rf8+ Ke1",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Be6 was best."
        }
      },
      {
        "eval": 418
      },
      {
        "eval": 715,
        "best": "c8d8",
        "variation": "Kd8 Nxc6+ Bxc6 Qxb8+ Kd7 Qa7 Re4 Qa5 Re5 Qd2 Rhe8 Qf4",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Kd8 was best."
        }
      },
      {
        "eval": 681
      },
      {
        "eval": 827
      },
      {
        "eval": 839
      },
      {
        "eval": 822
      },
      {
        "eval": 579,
        "best": "f1f7",
        "variation": "Rf7 Re7 Rxe7 Kxe7 Qxc7+ Bd7 Qxb7 Rh5 Be3 Rb5 Qc7 Rd5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rf7 was best."
        }
      },
      {
        "eval": 1031,
        "best": "h8f8",
        "variation": "Rhf8 Rxf8 Rxf8 Qa8 Rf5 Qa2 Ke7 Qc4 c6 Qg8 Be6 Qb8",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rhf8 was best."
        }
      },
      {
        "eval": 812
      },
      {
        "eval": 973
      },
      {
        "eval": 918
      },
      {
        "mate": 4,
        "best": "e8e2",
        "variation": "Re2 Qxc7+ Ke8 Re7+ Rxe7 Qxc8+ Kf7 Qc4 Ke6 Qe4+ Re5 Bxe5",
        "judgment": {
          "name": "Mistake",
          "comment": "Checkmate is now unavoidable. Re2 was best."
        }
      },
      {
        "mate": 3
      },
      {
        "mate": 3
      },
      {
        "eval": 1803,
        "best": "f7e7",
        "variation": "Rxe7 Rc4 Rh7+ Ke8 Qxc8#",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Lost forced checkmate sequence. Rxe7 was best."
        }
      },
      {
        "mate": 11,
        "best": "d8d7",
        "variation": "Kd7 Bg5+ Kc6 Qxc8 Rxg5 Rxc7+ Kd5 Qxb7+ Ke6 Qe4+ Re5 Qxg4+",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Checkmate is now unavoidable. Kd7 was best."
        }
      },
      {
        "eval": 1499
      },
      {
        "mate": 1,
        "best": "e8d7",
        "variation": "Kd7 Bf6+ Ke6 Bh8 Kd5 Qxc8 b6 Qa8+ c6 Qa2+ Ke4 Qe6+",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Checkmate is now unavoidable. Kd7 was best."
        }
      },
      {
        "mate": 0
      }
    ]
  },
  "SkKLSeOh": {
    "id": "SkKLSeOh",
    "status": "mate",
    "winner": "black",
    "moves": "e4 e5 Nf3 f5 Nxe5 Nf6 exf5 d6 Nf3 Bxf5 Bc4 d5 Be2 Bc5 d4 Bb6 O-O O-O Bg5 Qd6 c3 Ne4 Nbd2 c6 Bh4 Bc7 Nxe4 dxe4 Ne5 Qh6 Bg3 Bxe5 Bxe5 Nd7 Bg3 Nf6 Qb3+ Kh8 Qxb7 Nd5 Qb3 Rf6 Bc4 Nf4 Qb7 Raf8 Bxf4 Qxf4 d5 Rh6 g3 Qf3 Qxa7 Bh3 Rfe1 Qg2#",
    "players": {
      "white": {
        "user": {
          "name": "bunkerman"
        },
        "analysis": {
          "inaccuracy": 6,
          "mistake": 1,
          "blunder": 2,
          "acpl": 82,
          "accuracy": 73
        }
      },
      "black": {
        "user": {
          "name": "yuadsl3010"
        },
        "analysis": {
          "inaccuracy": 4,
          "mistake": 4,
          "blunder": 0,
          "acpl": 48,
          "accuracy": 87
        }
      }
    },
    "analysis": [
      {
        "eval": 18
      },
      {
        "eval": 22
      },
      {
        "eval": 18
      },
      {
        "eval": 139,
        "best": "b8c6",
        "variation": "Nc6 Bc4 Nf6 d3 a6 c3 Bc5 O-O d6 Re1",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Nc6 was best."
        }
      },
      {
        "eval": 119
      },
      {
        "eval": 167
      },
      {
        "eval": 92,
        "best": "f1c4",
        "variation": "Bc4 Qe7 d4 Nc6 O-O fxe4 Bf4 d5 Bb3 Be6",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Bc4 was best."
        }
      },
      {
        "eval": 140
      },
      {
        "eval": 138
      },
      {
        "eval": 137
      },
      {
        "eval": 70,
        "best": "d2d4",
        "variation": "d4 d5 Bd3 Bxd3 Qxd3 Bd6 O-O O-O Bg5 Nc6",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. d4 was best."
        }
      },
      {
        "eval": 72
      },
      {
        "eval": 62
      },
      {
        "eval": 149,
        "best": "f8d6",
        "variation": "Bd6 O-O Nc6 d4 Qd7 Nh4 Be6 f4 O-O Nc3",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Bd6 was best."
        }
      },
      {
        "eval": 145
      },
      {
        "eval": 171
      },
      {
        "eval": 177
      },
      {
        "eval": 179
      },
      {
        "eval": 179
      },
      {
        "eval": 194
      },
      {
        "eval": 158
      },
      {
        "eval": 168
      },
      {
        "eval": 77,
        "best": "g5h4",
        "variation": "Bh4 Nd7 Nbd2 Qh6 Qc1 Qg6 a4 c6 Be7 Rf7 Nh4 Qe6",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Bh4 was best."
        }
      },
      {
        "eval": 214,
        "best": "e4g5",
        "variation": "Nxg5 Nxg5 Qf6 f4 h6 Ngf3 Nd7 a4 a5 Kh1 c5 Nb3",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Nxg5 was best."
        }
      },
      {
        "eval": 209
      },
      {
        "eval": 330,
        "best": "b8d7",
        "variation": "Nd7 Nxe4 Bxe4 Bg3 Qg6 Nh4 Qh6 f3 g5 fxe4 gxh4 Bf2",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Nd7 was best."
        }
      },
      {
        "eval": 334
      },
      {
        "eval": 426,
        "best": "f5e4",
        "variation": "Bxe4 Bg3 Qe7 Ne5 a5 Re1 Nd7 Bd3 Nf6 f3 Bxd3 Nxd3",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Bxe4 was best."
        }
      },
      {
        "eval": 350
      },
      {
        "eval": 568,
        "best": "b8d7",
        "variation": "Nd7 Bc4+ Be6 Qb3 Bxc4 Qxc4+ Kh8 Bg3 Nxe5 Bxe5 Qe7 Bxc7",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Nd7 was best."
        }
      },
      {
        "eval": 366,
        "best": "d1b3",
        "variation": "Qb3+ Be6 Bc4 Re8 Ng4 Qg6 Nf6+ gxf6 Bxe6+ Kg7 Rae1 f5",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Qb3+ was best."
        }
      },
      {
        "eval": 378
      },
      {
        "eval": 313
      },
      {
        "eval": 302
      },
      {
        "eval": 300
      },
      {
        "eval": 282
      },
      {
        "eval": 290
      },
      {
        "eval": 492,
        "best": "f8f7",
        "variation": "Rf7 Rae1 b5 a4 a6 c4 Be6 Qc2 bxc4 Bxc4 Bd5 Be5",
        "judgment": {
          "name": "Mistake",
          "comment": "Mistake. Rf7 was best."
        }
      },
      {
        "eval": 495
      },
      {
        "eval": 452
      },
      {
        "eval": 332,
        "best": "a1e1",
        "variation": "Rae1 Nf4 Bxf4 Qxf4 Qxc6 Qd2 Bc4 Qxb2 Re3 Rac8 Qb5 Qd2",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Rae1 was best."
        }
      },
      {
        "eval": 510,
        "best": "d5f4",
        "variation": "Nf4 Rae1 g5 Qd1 Bh3 Bg4 Bxg2 Bxf4 gxf4 Kxg2 f3+ Kh1",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. Nf4 was best."
        }
      },
      {
        "eval": 400,
        "best": "c3c4",
        "variation": "c4 Nf4 Bxf4 Qxf4 Qe3 Qh4 Rad1 Rg6 Rfe1 Bh3 g3 Rf8",
        "judgment": {
          "name": "Inaccuracy",
          "comment": "Inaccuracy. c4 was best."
        }
      },
      {
        "eval": 396
      },
      {
        "eval": 382
      },
      {
        "eval": 363
      },
      {
        "eval": 53,
        "best": "a1e1",
        "variation": "Rae1 g5 Qe7 Qg6 Qe5 h5 f3 Nd3 Bxd3 exd3 Qe3 Kg8",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Rae1 was best."
        }
      },
      {
        "eval": 53
      },
      {
        "eval": -746,
        "best": "b7e7",
        "variation": "Qe7 Bh3 Qe5 Qxe5 dxe5 Rg6 g3 Bxf1 Rxf1 Rg5 e6 Re5",
        "judgment": {
          "name": "Blunder",
          "comment": "Blunder. Qe7 was best."
        }
      },
      {
        "eval": -747
      },
      {
        "eval": -723
      },
      {
        "eval": -707
      },
      {
        "mate": -3,
        "best": "c4e2",
        "variation": "Be2 Qxe2 Qe7 Kg8 dxc6 Qh5 h4 Bh3 Qxe4 Bxf1 Rxf1 Qc5",
        "judgment": {
          "name": "Mistake",
          "comment": "Checkmate is now unavoidable. Be2 was best."
        }
      },
      {
        "mate": -2
      },
      {
        "mate": -1
      },
      {
        "mate": 0
      }
    ]
  }
};

export const LICHESS_PGN_FIXTURES = {
  "P7jkl96z": "[Event \"rated classical game\"]\n[Site \"https://lichess.org/game/P7jkl96z\"]\n[Date \"2024.07.13\"]\n[Round \"-\"]\n[White \"FoodTeacher\"]\n[Black \"bunkerman\"]\n[Result \"0-1\"]\n[GameId \"P7jkl96z\"]\n[UTCDate \"2024.07.13\"]\n[UTCTime \"12:48:09\"]\n[WhiteElo \"1923\"]\n[BlackElo \"1900\"]\n[WhiteRatingDiff \"-23\"]\n[BlackRatingDiff \"+15\"]\n[Variant \"Standard\"]\n[TimeControl \"1500+20\"]\n[ECO \"B10\"]\n[Opening \"Caro-Kann Defense: Breyer Variation\"]\n[Termination \"Normal\"]\n\n1. e4 { [%eval 0.15] [%clk 0:25:00] } 1... c6 { [%eval 0.26] [%clk 0:25:00] } 2. d3 { [%eval 0.1] [%clk 0:25:15] } 2... d5 { [%eval 0.25] [%clk 0:25:16] } 3. Nd2 { [%eval 0.0] [%clk 0:25:33] } 3... dxe4 { [%eval 0.31] [%clk 0:25:10] } 4. dxe4 { [%eval 0.35] [%clk 0:25:50] } 4... e5 { [%eval 0.48] [%clk 0:25:19] } 5. Ngf3 { [%eval 0.31] [%clk 0:26:00] } 5... Bg4 { [%eval 0.72] [%clk 0:25:25] } 6. h3 { [%eval 0.69] [%clk 0:26:17] } 6... Bxf3 { [%eval 0.74] [%clk 0:25:25] } 7. Qxf3 { [%eval 0.73] [%clk 0:26:21] } 7... Nf6 { [%eval 0.94] [%clk 0:25:30] } 8. Nc4 { [%eval 0.95] [%clk 0:25:15] } 8... Nbd7 { [%eval 0.86] [%clk 0:25:29] } 9. Bg5 { [%eval 0.69] [%clk 0:25:26] } 9... Be7 { [%eval 1.12] [%clk 0:25:24] } 10. O-O-O { [%eval 1.08] [%clk 0:25:39] } 10... Qc7 { [%eval 1.17] [%clk 0:25:20] } 11. Qf5 { [%eval 0.3] [%clk 0:24:59] } 11... O-O-O { [%eval 0.96] [%clk 0:24:09] } 12. Rxd7 { [%eval -1.6] [%clk 0:23:56] } 12... Rxd7 { [%eval -1.84] [%clk 0:21:23] } 13. Nxe5 { [%eval -4.08] [%clk 0:23:18] } 13... g6 { [%eval -4.11] [%clk 0:21:03] } 14. Qf4 { [%eval -4.77] [%clk 0:22:28] } 14... Nh5 { [%eval -4.75] [%clk 0:18:57] } 15. Qg4 { [%eval -5.09] [%clk 0:21:28] } 15... Qxe5 { [%eval -5.16] [%clk 0:18:37] } 16. f4 { [%eval -5.76] [%clk 0:21:22] } 16... Qxe4 { [%eval -5.17] [%clk 0:17:12] } 17. Bd3 { [%eval -5.24] [%clk 0:21:31] } 17... Qe3+ { [%eval -5.3] [%clk 0:17:15] } 18. Kb1 { [%eval -5.25] [%clk 0:21:47] } 18... Bxg5 { [%eval -5.17] [%clk 0:16:57] } 19. fxg5 { [%eval -5.21] [%clk 0:22:07] } 19... Qe6 { [%eval -4.92] [%clk 0:16:21] } 0-1\n\n\n",
  "bZc4825l": "[Event \"rated rapid game\"]\n[Site \"https://lichess.org/game/bZc4825l\"]\n[Date \"2026.12.20\"]\n[Round \"-\"]\n[White \"Nermax\"]\n[Black \"bunkerman\"]\n[Result \"1-0\"]\n[GameId \"bZc4825l\"]\n[UTCDate \"2026.12.20\"]\n[UTCTime \"12:05:29\"]\n[WhiteElo \"1851\"]\n[BlackElo \"1881\"]\n[WhiteRatingDiff \"+16\"]\n[BlackRatingDiff \"-11\"]\n[Variant \"Standard\"]\n[TimeControl \"600+20\"]\n[ECO \"C45\"]\n[Opening \"Scotch Game: Potter Variation\"]\n[Termination \"Normal\"]\n\n1. e4 { [%eval 0.18] [%clk 0:10:00] } 1... e5 { [%eval 0.22] [%clk 0:10:00] } 2. Nf3 { [%eval 0.18] [%clk 0:10:15] } 2... Nc6 { [%eval 0.22] [%clk 0:10:14] } 3. d4 { [%eval 0.07] [%clk 0:10:31] } 3... exd4 { [%eval 0.04] [%clk 0:10:26] } 4. Nxd4 { [%eval 0.06] [%clk 0:10:48] } 4... Bc5 { [%eval 0.22] [%clk 0:10:39] } 5. Nb3 { [%eval 0.21] [%clk 0:11:03] } 5... Bb6 { [%eval 0.18] [%clk 0:10:52] } 6. Nc3 { [%eval 0.13] [%clk 0:11:17] } 6... d6 { [%eval 0.17] [%clk 0:10:57] } 7. Nd5 { [%eval -0.23] [%clk 0:11:18] } 7... Nge7 { [%eval 0.17] [%clk 0:10:53] } 8. Nxb6 { [%eval 0.13] [%clk 0:11:31] } 8... axb6 { [%eval -0.02] [%clk 0:11:05] } 9. Bd3 { [%eval -0.02] [%clk 0:11:46] } 9... Be6 { [%eval 0.22] [%clk 0:11:06] } 10. Bg5 { [%eval -0.09] [%clk 0:11:53] } 10... h6 { [%eval -0.02] [%clk 0:11:02] } 11. Bh4 { [%eval -0.51] [%clk 0:12:09] } 11... Qd7 { [%eval 0.22] [%clk 0:11:02] } 12. O-O { [%eval 0.1] [%clk 0:10:58] } 12... O-O-O { [%eval 0.35] [%clk 0:11:07] } 13. Bb5 { [%eval 0.2] [%clk 0:10:11] } 13... g5 { [%eval 0.25] [%clk 0:11:14] } 14. Bg3 { [%eval 0.2] [%clk 0:10:27] } 14... h5 { [%eval 0.19] [%clk 0:11:20] } 15. f3 { [%eval 0.2] [%clk 0:10:11] } 15... h4 { [%eval 0.19] [%clk 0:11:23] } 16. Bf2 { [%eval -0.37] [%clk 0:10:27] } 16... h3 { [%eval 0.88] [%clk 0:11:25] } 17. g3 { [%eval 0.45] [%clk 0:10:44] } 17... f5 { [%eval 2.0] [%clk 0:10:32] } 18. Nd4 { [%eval 2.04] [%clk 0:09:47] } 18... fxe4 { [%eval 2.17] [%clk 0:10:06] } 19. a4 { [%eval 1.89] [%clk 0:10:02] } 19... exf3 { [%eval 3.96] [%clk 0:10:07] } 20. a5 { [%eval 3.85] [%clk 0:10:18] } 20... bxa5 { [%eval 4.64] [%clk 0:10:02] } 21. Rxa5 { [%eval 1.73] [%clk 0:10:12] } 21... Nxa5 { [%eval 1.84] [%clk 0:08:42] } 22. Bxd7+ { [%eval 1.62] [%clk 0:10:26] } 22... Bxd7 { [%eval 1.57] [%clk 0:08:29] } 23. Qa1 { [%eval 1.45] [%clk 0:10:14] } 23... Nac6 { [%eval 2.16] [%clk 0:08:06] } 24. Qa8+ { [%eval 2.05] [%clk 0:10:04] } 24... Nb8 { [%eval 1.79] [%clk 0:08:14] } 25. Nxf3 { [%eval 0.0] [%clk 0:10:12] } 25... g4 { [%eval 0.0] [%clk 0:08:07] } 26. Nd4 { [%eval 0.0] [%clk 0:10:21] } 26... Nc6 { [%eval 1.06] [%clk 0:08:08] } 27. Nb5 { [%eval 0.9] [%clk 0:09:29] } 27... Rde8 { [%eval 4.32] [%clk 0:06:45] } 28. Na7+ { [%eval 4.18] [%clk 0:09:19] } 28... Nxa7 { [%eval 7.15] [%clk 0:05:31] } 29. Bxa7 { [%eval 6.81] [%clk 0:09:31] } 29... Kd8 { [%eval 8.27] [%clk 0:05:27] } 30. Qxb8+ { [%eval 8.39] [%clk 0:08:42] } 30... Bc8 { [%eval 8.22] [%clk 0:04:58] } 31. Bd4 { [%eval 5.79] [%clk 0:08:40] } 31... Rh5 { [%eval 10.31] [%clk 0:04:51] } 32. Bc3 { [%eval 8.12] [%clk 0:06:22] } 32... Rd5 { [%eval 9.73] [%clk 0:03:26] } 33. Rf7 { [%eval 9.18] [%clk 0:05:34] } 33... Rc5 { [%eval #4] [%clk 0:02:30] } 34. Bf6+ { [%eval #3] [%clk 0:05:20] } 34... Re7 { [%eval #3] [%clk 0:02:01] } 35. Bxe7+ { [%eval 18.03] [%clk 0:05:26] } 35... Ke8 { [%eval #11] [%clk 0:02:08] } 36. Rh7 { [%eval 14.99] [%clk 0:05:29] } 36... Rxc2 { [%eval #1] [%clk 0:02:16] } 37. Qxc8# { [%eval #0] [%clk 0:05:00] } 1-0\n\n\n",
  "SkKLSeOh": "[Event \"rated rapid game\"]\n[Site \"https://lichess.org/game/SkKLSeOh\"]\n[Date \"2026.12.26\"]\n[Round \"-\"]\n[White \"bunkerman\"]\n[Black \"yuadsl3010\"]\n[Result \"0-1\"]\n[GameId \"SkKLSeOh\"]\n[UTCDate \"2026.12.26\"]\n[UTCTime \"10:19:37\"]\n[WhiteElo \"1891\"]\n[BlackElo \"1897\"]\n[WhiteRatingDiff \"-9\"]\n[BlackRatingDiff \"+6\"]\n[Variant \"Standard\"]\n[TimeControl \"600+5\"]\n[ECO \"C40\"]\n[Opening \"Latvian Gambit\"]\n[Termination \"Normal\"]\n\n1. e4 { [%eval 0.18] [%clk 0:10:00] } 1... e5 { [%eval 0.22] [%clk 0:10:00] } 2. Nf3 { [%eval 0.18] [%clk 0:09:58] } 2... f5 { [%eval 1.39] [%clk 0:10:03] } 3. Nxe5 { [%eval 1.19] [%clk 0:09:44] } 3... Nf6 { [%eval 1.67] [%clk 0:10:07] } 4. exf5 { [%eval 0.92] [%clk 0:09:38] } 4... d6 { [%eval 1.4] [%clk 0:10:09] } 5. Nf3 { [%eval 1.38] [%clk 0:09:34] } 5... Bxf5 { [%eval 1.37] [%clk 0:10:12] } 6. Bc4 { [%eval 0.7] [%clk 0:09:31] } 6... d5 { [%eval 0.72] [%clk 0:10:08] } 7. Be2 { [%eval 0.62] [%clk 0:09:20] } 7... Bc5 { [%eval 1.49] [%clk 0:10:09] } 8. d4 { [%eval 1.45] [%clk 0:09:17] } 8... Bb6 { [%eval 1.71] [%clk 0:09:52] } 9. O-O { [%eval 1.77] [%clk 0:09:07] } 9... O-O { [%eval 1.79] [%clk 0:09:55] } 10. Bg5 { [%eval 1.79] [%clk 0:08:49] } 10... Qd6 { [%eval 1.94] [%clk 0:09:39] } 11. c3 { [%eval 1.58] [%clk 0:08:32] } 11... Ne4 { [%eval 1.68] [%clk 0:08:46] } 12. Nbd2 { [%eval 0.77] [%clk 0:07:59] } 12... c6 { [%eval 2.14] [%clk 0:08:19] } 13. Bh4 { [%eval 2.09] [%clk 0:07:09] } 13... Bc7 { [%eval 3.3] [%clk 0:08:05] } 14. Nxe4 { [%eval 3.34] [%clk 0:06:35] } 14... dxe4 { [%eval 4.26] [%clk 0:07:13] } 15. Ne5 { [%eval 3.5] [%clk 0:06:36] } 15... Qh6 { [%eval 5.68] [%clk 0:05:20] } 16. Bg3 { [%eval 3.66] [%clk 0:06:25] } 16... Bxe5 { [%eval 3.78] [%clk 0:05:14] } 17. Bxe5 { [%eval 3.13] [%clk 0:06:00] } 17... Nd7 { [%eval 3.02] [%clk 0:05:15] } 18. Bg3 { [%eval 3.0] [%clk 0:05:55] } 18... Nf6 { [%eval 2.82] [%clk 0:05:03] } 19. Qb3+ { [%eval 2.9] [%clk 0:05:36] } 19... Kh8 { [%eval 4.92] [%clk 0:05:04] } 20. Qxb7 { [%eval 4.95] [%clk 0:05:25] } 20... Nd5 { [%eval 4.52] [%clk 0:04:11] } 21. Qb3 { [%eval 3.32] [%clk 0:03:47] } 21... Rf6 { [%eval 5.1] [%clk 0:03:28] } 22. Bc4 { [%eval 4.0] [%clk 0:03:36] } 22... Nf4 { [%eval 3.96] [%clk 0:03:15] } 23. Qb7 { [%eval 3.82] [%clk 0:02:45] } 23... Raf8 { [%eval 3.63] [%clk 0:03:09] } 24. Bxf4 { [%eval 0.53] [%clk 0:01:24] } 24... Qxf4 { [%eval 0.53] [%clk 0:03:10] } 25. d5 { [%eval -7.46] [%clk 0:00:42] } 25... Rh6 { [%eval -7.47] [%clk 0:02:56] } 26. g3 { [%eval -7.23] [%clk 0:00:35] } 26... Qf3 { [%eval -7.07] [%clk 0:02:53] } 27. Qxa7 { [%eval #-3] [%clk 0:00:09] } 27... Bh3 { [%eval #-2] [%clk 0:02:56] } 28. Rfe1 { [%eval #-1] [%clk 0:00:09] } 28... Qg2# { [%eval #0] [%clk 0:02:52] } 0-1\n\n\n"
};
