# Renders vehicle sprites. All images in one group share a canvas, so poses and colours swap without jitter.
COLOURS = dict(red=(.62, .012, .015), blue=(.008, .10, .60), yellow=(.88, .46, .008), green=(.015, .30, .06),
               white=(.80, .82, .85), purple=(.19, .025, .48), silver=(.42, .45, .49), orange=(.85, .17, .01), teal=(.01, .30, .33))
POSES = dict(L2=16, L1=8, C=0, R1=-8, R2=-16)   # degrees, + = nose to the left
STEER = 1.0                                     # extra front wheel angle per degree of body yaw
